import type { CheckItem } from "./types";
import { unzipSync, strFromU8 } from "fflate";
import { parseExpiryMonth } from "./check-workflow";
import { addMonths, keepExisting } from "./rules";

export type ReconciliationRow = { row: number; description: string; quantity: string; expiry: string; item_code: string; location: string };
export function parseDelimited(input: string): string[][] {
  const firstLine=input.split(/\r?\n/,1)[0];
  const separator=input.includes("\t")?"\t":(!firstLine.includes(",")&&firstLine.includes(";")?";":",");
  const rows:string[][]=[]; let row:string[]=[],cell="",quoted=false;
  for(let n=0;n<input.length;n++){
    const c=input[n];
    if(c==='"'){if(quoted&&input[n+1]==='"'){cell+='"';n++;}else quoted=!quoted;}
    else if(c===separator&&!quoted){row.push(cell);cell="";}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&input[n+1]==='\n')n++;row.push(cell);if(row.some(v=>v.trim()))rows.push(row);row=[];cell="";}
    else cell+=c;
  }
  if(quoted)throw new Error("A quoted CSV field is not closed.");
  row.push(cell);if(row.some(v=>v.trim()))rows.push(row);return rows;
}
const normalize=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const aliases={
  description:["description","item description","product description","medicine dose","item","product","medicine","medication","equipment","name","item name","medicine name","equipment name","item medicine"],
  quantity:["quantity","qty","packs","pack quantity","quantity in kit","final packs","quantity on board","in stock","stock on hand","count","no of packs","qty on board","quantity remaining"],
  expiry:["expiry","expiry date","exp","expiration","expiration date","expiries","expiry dates","expiry breakdown","expiration dates","use by"],
  item_code:["item id","reg code","code","item code","reference","product code","regulatory code"],
  location:["bag","location","bag location","storage location","kit bag"],
};

export function reconciliationHeader(rows:string[][]){
  return rows.slice(0,50).findIndex(cells=>{
    const names=cells.map(value=>normalize(value).replace(/ \d+$/,""));
    return names.some(name=>aliases.description.includes(name)) &&
      names.some(name=>aliases.quantity.includes(name)||aliases.expiry.includes(name));
  });
}

export function reconciliationRows(rows:string[][],directoryLayout=false):ReconciliationRow[]{
  if(rows.length>2000)throw new Error("Import up to 2,000 source rows at a time.");
  const header=reconciliationHeader(rows);
  const names=rows[header]?.map(normalize)??[];
  const indexes=(key:keyof typeof aliases)=>names.flatMap((name,index)=>{
    const [,base,slot]=/^(.*?)(?: (\d+))?$/.exec(name) ?? [];
    return aliases[key].includes(base) ? [{index,slot:slot??"1"}] : [];
  });
  const quantityColumns=indexes("quantity"),expiryColumns=indexes("expiry");
  const result:ReconciliationRow[]=[];
  for(const cells of rows.slice(header+1)){
    const read=(index:number|undefined)=>String(cells[index??-1]??"").trim();
    const get=(key:keyof typeof aliases,fallback:number)=>read(header>=0?indexes(key)[0]?.index:fallback);
    const description=get("description",directoryLayout?2:0);
    const item_code=get("item_code",directoryLayout?-1:3);
    const location=get("location",directoryLayout?-1:4);
    const quantity=get("quantity",directoryLayout?6:1);
    const expiry=get("expiry",directoryLayout?8:2);
    if((!description&&!item_code)||reconciliationHeader([cells])===0)continue;
    if(directoryLayout&&header<0&&!/^\d+$/.test(quantity))continue;
    const add=(quantity:string,expiry:string)=>result.push({row:result.length+2,description,quantity,expiry,item_code,location});
    const breakdown=expiry.split(/[;\n]+/).map(part=>/^\s*(\d+)\s*[x×]\s*(.+?)\s*$/i.exec(part));
    if(breakdown.length&&breakdown.every(match=>match!==null)&&(!quantity||breakdown.reduce((sum,match)=>sum+Number(match?.[1]),0)===Number(quantity))){
      for(const match of breakdown)if(match)add(match[1],match[2]);
    }else if(expiryColumns.length>1){
      const used=expiryColumns.filter(column=>read(column.index)||read(quantityColumns.find(q=>q.slot===column.slot)?.index));
      if(!used.length)add(quantity,expiry);
      for(const column of used)add(read(quantityColumns.find(q=>q.slot===column.slot)?.index),read(column.index));
    }else add(quantity,expiry);
  }
  return result;
}
export function matchingCandidates(row:ReconciliationRow,items:CheckItem[]):{item:CheckItem;score:number;reason:string}[]{
  const input=normalize(row.description), words=new Set(input.split(" ").filter(w=>w.length>2));
  return items.map(item=>{
    const code=String(item.attributes?.item_id??item.source_code.split("|")[0]);
    const matchingBag=!!row.location&&normalize(row.location)===normalize(item.location);
    if(row.item_code&&normalize(row.item_code)===normalize(code))return{item,score:matchingBag?1.1:1,reason:"Exact item ID; verify bag, strength and pack size"};
    const description=normalize(String(item.attributes?.original_description??item.description));
    if(input&&input===description)return{item,score:matchingBag?.98:.95,reason:"Same description; confirm strength and pack size"};
    const tokens=new Set(description.split(" ").filter(w=>w.length>2));
    const overlap=[...words].filter(w=>tokens.has(w)).length;
    const union=new Set([...words,...tokens]).size;
    return{item,score:union?overlap/union:0,reason:"Description similarity only — confirm item identity"};
  }).filter(c=>c.score>.15).sort((a,b)=>b.score-a.score).slice(0,5);
}
export function reconciliationExpiry(value:string):{expiry:string;no_expiry:boolean}{
  if(/^(ned|no expiry)$/i.test(value.trim()))return{expiry:"",no_expiry:true};
  if(/^\d{5}(?:\.\d+)?$/.test(value.trim())){
    const date=new Date(Date.UTC(1899,11,30)+Number(value)*86400000);
    return{expiry:date.toISOString().slice(0,7)+"-01",no_expiry:false};
  }
  const isoDay=/^(\d{4}-\d{2})-\d{2}(?:T.*)?$/.exec(value.trim());
  const namedMonth=/^([a-z]{3})[a-z]*[ -/]+(\d{2}|\d{4})$/i.exec(value.trim());
  const month=namedMonth ? ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(namedMonth[1].toLowerCase())+1 : 0;
  return{expiry:parseExpiryMonth(isoDay?.[1]??(month&&namedMonth?`${month}/${namedMonth[2]}`:value)),no_expiry:false};
}

export function reconciliationStockStatus(row:ReconciliationRow,checkDate:string,validUntil:string){
  if(row.quantity.trim()==="0")return "Zero packs recorded";
  try{
    const {expiry,no_expiry}=reconciliationExpiry(row.expiry);
    if(!no_expiry&&addMonths(expiry,1)<=checkDate)return "Expired by check date";
    return keepExisting(expiry,no_expiry,validUntil) ? "Can keep if still on board" : "Expires before coverage ends";
  }catch{return "Expiry needs confirmation";}
}

// XLSX stays in the browser. Only explicitly confirmed mappings reach Supabase.
export function readXlsxSheets(bytes:Uint8Array):{name:string;rows:string[][]}[]{
  if(bytes.length>10_000_000)throw new Error("Use a workbook smaller than 10 MB.");
  let uncompressed=0,count=0;
  const zip=unzipSync(bytes, {filter:entry=>{uncompressed+=entry.originalSize;count++;if(uncompressed>40_000_000||entry.originalSize>25_000_000||count>5000)throw new Error("This workbook expands beyond the browser import limit.");return true;}});
  if(Object.values(zip).reduce((n,v)=>n+v.length,0)>40_000_000)throw new Error("This workbook is too large to reconcile in the browser.");
  const xml=(name:string)=>{if(!zip[name])throw new Error(`Workbook part missing: ${name}`);return new DOMParser().parseFromString(strFromU8(zip[name]),"application/xml");};
  const elements=(node:Document|Element,name:string)=>Array.from(node.getElementsByTagNameNS("*",name));
  const shared=zip["xl/sharedStrings.xml"]?elements(xml("xl/sharedStrings.xml"),"si").map(si=>elements(si,"t").map(t=>t.textContent??"").join("")):[];
  const rels=new Map(elements(xml("xl/_rels/workbook.xml.rels"),"Relationship").map(r=>[r.getAttribute("Id"),r.getAttribute("Target")??""]));
  return elements(xml("xl/workbook.xml"),"sheet").map(sheet=>{
    const rel=sheet.getAttribute("r:id"),target=rels.get(rel)??"";
    const path=target.startsWith("/")?target.slice(1):"xl/"+target.replace(/^\.\//,"");
    const rows=elements(xml(path),"row").map(row=>{
      const cells:string[]=[];
      for(const c of elements(row,"c")){
        const col=(c.getAttribute("r")??"A1").match(/^[A-Z]+/)?.[0]??"A";
        const index=[...col].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1;
        const raw=elements(c,"v")[0]?.textContent??"";
        cells[index]=c.getAttribute("t")==="s"?shared[Number(raw)]??"":c.getAttribute("t")==="inlineStr"?elements(c,"t").map(t=>t.textContent??"").join(""):raw;
      }
      return Array.from({length:cells.length},(_,n)=>cells[n]??"");
    });return{name:sheet.getAttribute("name")??"Sheet",rows};
  });
}
