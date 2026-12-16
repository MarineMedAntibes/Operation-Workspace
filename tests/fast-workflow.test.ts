import { installStorageFixture } from "./storage-fixture";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { parseExpiryMonth, workflowSchemas } from "../src/lib/check-workflow";
import { matchingCandidates, parseDelimited, reconciliationRows, reconciliationStockStatus } from "../src/lib/reconciliation";
import { demoWorkspace } from "../src/lib/demo";

test("quick expiry entry accepts both formats and rejects malformed months",()=>{
 assert.equal(parseExpiryMonth("02/12"),"2012-02-01");assert.equal(parseExpiryMonth("02/2012"),"2012-02-01");assert.equal(parseExpiryMonth("2/28"),"2028-02-01");
 for(const input of ["13/28","00/2028","02/2","2028-02-12","unknown"])assert.throws(()=>parseExpiryMonth(input));
 assert.throws(()=>workflowSchemas.save_line_slots.parse({item_id:"test",phase:"arrival",slots:[1,2,3,4].map(()=>({quantity:1,no_expiry:true,expiry:""})),expected_batch_ids:[]}));
});
test("reconciliation preserves CSV quoting and produces suggestions without confirming mappings",()=>{
 const rows=reconciliationRows(parseDelimited('description,quantity,expiry,item ID,bag\n"Dressing, sterile",2,02/28,,First aid\n"Quoted ""item""",1,NED,,Bag'));
 assert.equal(rows[0].description,"Dressing, sterile");assert.equal(rows[1].description,'Quoted "item"');
 const data=demoWorkspace();const candidate=matchingCandidates({...rows[0],item_code:data.check_items[0].source_code},data.check_items);
 assert.ok(Array.isArray(candidate));assert.equal("confirmed" in rows[0],false);
 assert.throws(()=>parseDelimited('"unfinished'));
});
test("reconciliation reads directory pack breakdowns and legacy numbered expiry columns",()=>{
 const directory=reconciliationRows([
  ["Northern Light kit directory"],[],
  ["Item ID","Description","Bag","Final packs","Expiry breakdown"],
  ["X1","Dressing","First aid","3","1 x Nov-26; 2 x 02/2028"],
 ]);
 assert.deepEqual(directory.map(row=>[row.quantity,row.expiry]),[["1","Nov-26"],["2","02/2028"]]);
 assert.equal(reconciliationStockStatus(directory[0],"2026-12-01","2027-12-01"),"Expired by check date");
 assert.equal(reconciliationStockStatus(directory[1],"2026-12-01","2027-12-01"),"Can keep if still on board");
 const legacy=reconciliationRows([
  ["Equipment name","Qty 1","Expiry 1","Qty 2","Expiry 2"],
  ["Dressing","1","06/27","2","NED"],
 ]);
 assert.deepEqual(legacy.map(row=>[row.quantity,row.expiry]),[["1","06/27"],["2","NED"]]);
 assert.equal(reconciliationStockStatus(legacy[0],"2026-12-01","2027-12-01"),"Expires before coverage ends");
});
test("three-slot saves are atomic, preserve correction history and reject stale edits",async()=>{
 const db=new PGlite({ extensions: { pgcrypto } });try{
  await db.exec(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;`);
  await installStorageFixture(db);
  const dir=new URL("../supabase/migrations/",import.meta.url);for(const n of(await readdir(dir)).filter(n=>n.endsWith(".sql")).sort())await db.exec(await readFile(new URL(n,dir),"utf8"));
  const staff="00000000-0000-0000-0000-000000000001";await db.exec(`insert into auth.users values('${staff}');insert into public.staff_members values('${staff}','Tester');`);
  const id=async(sql:string,args:unknown[]=[]) => (await db.query<{id:string}>(sql,args)).rows[0].id;
  const client=await id("insert into public.clients(name)values('Fixture')returning id"),vessel=await id("insert into public.vessels(name,client_id,framework,crew)values('Fixture',$1,'MSN',10)returning id",[client]);
  const template=await id("insert into public.kit_templates(name,framework,category,version,published)values('Fixture','MSN','CAT B','test',true)returning id");
  const ti=await id("insert into public.template_items(template_id,source_code,description,baseline_packs,scaling,unit_price)values($1,'CODE','Fixture item',5,'band',10)returning id",[template]);
  const check=await id("insert into public.kit_checks(vessel_id,client_id,template_id,check_date,valid_until,crew,job_type)values($1,$2,$3,'2026-11-20','2027-11-20',10,'Routine Refill')returning id",[vessel,client,template]);
  const item=await id("insert into public.check_items(check_id,template_item_id,source_code,description,required_packs,unit_price)values($1,$2,'CODE','Fixture item',5,10)returning id",[check,ti]);
  await db.exec(`set role authenticated;set request.jwt.claim.sub='${staff}';`);
  const run=async(action:string,payload:object)=>db.query("select public.workspace_command($1,$2::jsonb)",[action,JSON.stringify(payload)]);
  const payload={item_id:item,phase:"arrival",slots:[{quantity:2,expiry:"2028-02-01",no_expiry:false},{quantity:1,expiry:"2026-02-01",no_expiry:false},{quantity:1,expiry:"2029-02-01",no_expiry:false}],expected_batch_ids:[],reviewed:true};
  await run("save_line_slots",payload);
  const rows=(await db.query<{id:string;kind:string}>("select id,kind from public.batches where voided_at is null")).rows;
  assert.equal(rows.length,3);assert.deepEqual(rows.map(r=>r.kind).sort(),["kept","kept","removed"]);
  assert.equal((await db.query<{assessment_state:string}>("select assessment_state from public.check_items")).rows[0].assessment_state,"reviewed");
  await assert.rejects(()=>run("save_line_slots",payload),/This line changed/);
  const expected_batch_ids=rows.map(r=>r.id);
  await assert.rejects(()=>run("save_line_slots",{...payload,expected_batch_ids,slots:[...payload.slots,{quantity:1,expiry:"2030-02-01",no_expiry:false}]}),/no more than three/);
  assert.equal((await db.query("select id from public.batches where voided_at is null")).rows.length,3);
  await run("save_line_slots",{...payload,expected_batch_ids,slots:[{quantity:3,expiry:"2028-02-01",no_expiry:false}]});
  assert.equal((await db.query("select id from public.batches where voided_at is not null")).rows.length,3);
  assert.equal(Number((await db.query<{kept:number;needed:number}>("select kept,needed from public.line_quantities where id=$1",[item])).rows[0].kept),3);
  const current=(await db.query<{id:string}>("select id from public.batches where voided_at is null")).rows;
  await run("reconcile_stock",{check_id:check,source_name:"Prior list",groups:[{item_id:item,slots:[{quantity:1,expiry:"2029-01-01",no_expiry:false}],expected_batch_ids:current.map(r=>r.id),source_rows:[{row:2,description:"Fixture item",quantity:1,expiry:"01/29"}]}]});
  assert.equal((await db.query<{assessment_state:string}>("select assessment_state from public.check_items where id=$1",[item])).rows[0].assessment_state,"unreviewed","matching stock must still be physically assessed");
  assert.ok((await db.query("select id from public.audit_events where action='save_line_slots' and details->'previous_batches' is not null")).rows.length>=2);
  await run("save_check_setup",{check_id:check,workflow:{finance:{standard_fee:100,assessment_fee_override:50,pricing_reviewed:true,tax_reviewed:true,extras:[]}}});
  await run("save_check_header",{check_id:check,check_date:"2026-11-25",valid_until:"2027-11-25",crew:20,job_type:"Routine Refill",loyalty:false,reason:"Corrected crew and check day"});
  const revised=(await db.query<{required_packs:number}>("select required_packs from public.check_items where id=$1",[item])).rows[0];assert.equal(Number(revised.required_packs),10);
  const review=(await db.query<{attributes:{workflow:{finance:Record<string,unknown>}}}>("select attributes from public.kit_checks where id=$1",[check])).rows[0].attributes.workflow.finance;
  assert.equal(review.pricing_reviewed,false);assert.equal(review.tax_reviewed,false);assert.equal(review.standard_fee,undefined);
  await assert.rejects(()=>run("save_line_slots",{...payload,expected_valid_until:"2027-11-20",expected_required_packs:5}),/settings changed/);

  await db.exec("reset role");
  const replacement=await id("insert into public.kit_templates(name,framework,category,version,published) values('Replacement','MSN','CAT A','test',true) returning id");
  const replacementLine=await id("insert into public.template_items(template_id,source_code,description,baseline_packs,scaling,unit_price,attributes) values ($1,'NEW','Replacement item',2,'band',5,'{\"maximum_packs\":3,\"crew_packs\":{\"10\":4,\"50\":7}}') returning id",[replacement]);
  await assert.rejects(()=>db.query("update public.template_items set attributes=attributes || '{\"crew_packs\":{\"30\":1.5}}' where id=$1",[replacementLine]),/whole-pack quantities/);
  await assert.rejects(()=>db.query("update public.template_items set attributes=attributes || '{\"primary_catalogue_product_id\":\"missing\"}' where id=$1",[replacementLine]),/catalogue product with a supplier/);
  const supplier=await id("insert into public.vendors(name) values('Supplier A') returning id");
  const otherSupplier=await id("insert into public.vendors(name) values('Supplier B') returning id");
  const product=await id("insert into public.vendor_products(vendor_id,description) values($1,'Supplier product') returning id",[supplier]);
  const assignSupplier=(attrs:object)=>db.query("update public.template_items set attributes=attributes || $2::jsonb where id=$1",[replacementLine,JSON.stringify(attrs)]);
  await assignSupplier({primary_supplier_id:supplier});
  await assert.rejects(()=>assignSupplier({primary_supplier_id:otherSupplier,primary_catalogue_product_id:product}),/product from the selected supplier/);
  await assignSupplier({primary_catalogue_product_id:product});
  await db.exec("set role authenticated");
  const draft=await id("select public.workspace_command('create_check',$1::jsonb) as id",[JSON.stringify({vessel_id:vessel,template_id:template,check_date:"2026-11-20",job_type:"Routine Refill"})]);
  const change=(checkId:string)=>db.query("select public.change_check_template($1::jsonb)",[JSON.stringify({check_id:checkId,expected_template_id:template,template_id:replacement})]);
  await assert.rejects(()=>change(check),/before recording stock/);
  await change(draft);
  const nextLines=await db.query<{source_code:string;required_packs:string}>("select source_code,required_packs from public.check_items where check_id=$1",[draft]);
  assert.equal(nextLines.rows[0].source_code,"NEW");
  assert.equal(Number(nextLines.rows[0].required_packs),4);
  await run("save_check_header",{check_id:draft,check_date:"2026-11-20",valid_until:"2027-11-20",crew:45,job_type:"Routine Refill",loyalty:false,reason:"Corrected crew"});
  const updated=await db.query<{required_packs:string}>("select required_packs from public.check_items where check_id=$1",[draft]);
  assert.equal(Number(updated.rows[0].required_packs),7);
  await assert.rejects(()=>change(draft),/already changed/);
  await db.query("insert into storage.objects values ('kit-check-attachments',$1)",[`${draft}/oxygen/certificate.pdf`]);
  await assert.rejects(()=>db.query("insert into storage.objects values ('kit-check-attachments',$1)",[`${draft}/wrong/certificate.pdf`]),/row-level security/);
  assert.equal((await db.query("select name from storage.objects")).rows.length,1);
  const manage=(action:string,checkId:string)=>db.query("select public.manage_kit_check($1,$2::jsonb)",[action,JSON.stringify({check_id:checkId})]);
  await assert.rejects(()=>manage("delete_kit_check",draft),/has saved work or documents/);
  await assert.rejects(()=>manage("delete_kit_check",check),/has saved work or documents/);
  await manage("archive_kit_check",check);
  assert.ok((await db.query("select id from public.kit_checks where id=$1 and attributes ? 'archived_at'",[check])).rows.length);
  await manage("restore_kit_check",check);
  assert.equal((await db.query("select id from public.kit_checks where id=$1 and attributes ? 'archived_at'",[check])).rows.length,0);
  const empty=await id("select public.workspace_command('create_check',$1::jsonb) as id",[JSON.stringify({vessel_id:vessel,template_id:template,check_date:"2026-11-20",job_type:"Routine Refill"})]);
  await manage("delete_kit_check",empty);
  assert.equal((await db.query("select id from public.kit_checks where id=$1",[empty])).rows.length,0);
  await db.exec("reset role");
  const sourceTemplate=await id("insert into public.kit_templates(name,framework,category,version) values('Review B','MSN','CAT B','review') returning id");
  const targetTemplate=await id("insert into public.kit_templates(name,framework,category,version) values('Review A','MSN','CAT A','review') returning id");
  const sourceLine=await id("insert into public.template_items(template_id,source_code,description,pack_description,baseline_packs,scaling,unit_price,attributes) values($1,'S','Reviewed description','Box',1,'fixed',4,'{\"item_id\":\"Example (CAT B) [E]\",\"price_quantity_reviewed\":true}') returning id",[sourceTemplate]);
  const inherited=await id("insert into public.template_items(template_id,source_code,description,pack_description,baseline_packs,scaling,unit_price,attributes) values($1,'D','Draft description','Box',1,'fixed',2,'{\"item_id\":\"Example (CAT A) [E]\"}') returning id",[targetTemplate]);
  const preserved=await id("insert into public.template_items(template_id,source_code,description,pack_description,baseline_packs,scaling,unit_price,attributes) values($1,'P','Keep my edit','Box',1,'fixed',3,'{\"item_id\":\"Example (CAT A) [E]\",\"price_quantity_reviewed\":true}') returning id",[targetTemplate]);
  const revision=await id("select edit_revision as id from public.template_items where id=$1",[sourceLine]);
  await db.exec("set role authenticated");
  await db.query("select public.share_reviewed_template_item($1::jsonb)",[JSON.stringify({item_id:sourceLine,expected_revision:revision})]);
  const merged=await db.query("select description, attributes->>'price_quantity_reviewed' as reviewed from public.template_items where id=$1",[inherited]);
  assert.deepEqual(merged.rows,[{description:"Reviewed description",reviewed:"true"}]);
  assert.deepEqual((await db.query("select description from public.template_items where id=$1",[preserved])).rows,[{description:"Keep my edit"}]);
  const setPrice=async(item:string,templateId:string,code:string,scope:string,price:number)=>{
   const row=(await db.query<{edit_revision:string;description:string;attributes:object}>("select edit_revision,description,attributes from public.template_items where id=$1",[item])).rows[0];
   return db.query("select public.save_catalogue_priced_template_item($1::jsonb)",[JSON.stringify({
    item_id:item,template_id:templateId,expected_revision:row.edit_revision,source_code:code,description:row.description,
    location:"",pack_description:"Box",scaling:"fixed",baseline_packs:1,unit_price:price,attributes:row.attributes,price_scope:scope,
   })]);
  };
  await setPrice(preserved,targetTemplate,"P","line",9);
  await db.exec("reset role");
  await db.query("update public.template_items set baseline_packs=2 where id=$1",[inherited]);
  await db.exec("set role authenticated");
  await setPrice(sourceLine,sourceTemplate,"S","official",7);
  const prices=await db.query<{source_code:string;unit_price:string;baseline_packs:string}>(
   "select source_code,unit_price,baseline_packs from public.template_items where template_id=$1 order by source_code",[targetTemplate]);
  assert.deepEqual(prices.rows.map(row=>[row.source_code,Number(row.unit_price),Number(row.baseline_packs)]),[["D",7,2],["P",9,1]]);
  await db.exec("reset role; set role anon");
  assert.equal((await db.query("select name from storage.objects")).rows.length,0);

 }finally{await db.close();}
});
