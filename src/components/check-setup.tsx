"use client";
import { DraftActions, useDraftHistory } from "./draft-history";
import DraftForm from "./draft-form";
import { useEffect, useState } from "react";
import { workflowSchema, equipmentStatus } from "@/lib/check-workflow";
import { crewBand, addMonths } from "@/lib/rules";
import type { KitCheck, Workspace } from "@/lib/types";
import { canChangeCheckTemplate, type Action } from "@/lib/commands";
import { isOxygenSetLine } from "@/lib/oxygen-pricing";

export type CheckPanelProps={data:Workspace;check:KitCheck;busy:boolean;command:(action:Action,payload:Record<string,unknown>)=>Promise<boolean|undefined>;serverError?:string};
export function CheckTemplateEditor({data,check,busy,command,dirty}:CheckPanelProps&{dirty:boolean}){
 const [templateId,setTemplateId]=useState("");
 const selected=data.kit_templates.find(template=>template.id===check.template_id);
 const vessel=data.vessels.find(row=>row.id===check.vessel_id);
 const options=data.kit_templates.filter(template=>template.published&&template.id!==check.template_id&&
  (template.framework==="ALL"||template.framework===vessel?.framework));
 const editable=canChangeCheckTemplate(data,check);
 return <section className="panel workflow-panel">
  <div className="section-heading"><div><h2>Kit template</h2><p>{selected ? `${selected.name} · ${selected.version}` : "Template unavailable"}</p></div></div>
  {editable&&options.length>0 ? <form className="workflow-actions" onSubmit={async event=>{
   event.preventDefault();
   if(busy||dirty||!templateId||!window.confirm("Replace the current kit list? Pricing defaults for the old template will reset. Saved setup details and attachments stay on this check."))return;
   if(await command("change_check_template",{check_id:check.id,expected_template_id:check.template_id,template_id:templateId}))setTemplateId("");
  }}>
   <label>Replacement template<select required value={templateId} disabled={busy||dirty} onChange={event=>setTemplateId(event.target.value)}>
    <option value="">Choose a published template</option>
    {options.map(template=><option value={template.id} key={template.id}>{template.name} · {template.version}</option>)}
   </select></label>
   <button className="secondary" disabled={busy||dirty||!templateId}>Change template</button>
   {dirty&&<small>Save configuration before changing the template.</small>}
  </form> : <p>{editable ? "No other compatible published templates are available." : "Template changes are available on new checks before stock entry, line edits, or quoting."}</p>}
 </section>;
}
export function CheckHeaderEditor({check,busy,command}:CheckPanelProps){
 const [open,setOpen]=useState(false),[message,setMessage]=useState("");
 return <section className="panel workflow-panel"><div className="section-heading"><div><h2>Dates, crew and job</h2><p>{check.check_date} · coverage to {check.valid_until} · {check.crew} crew · {check.job_type}</p></div><button className="secondary" disabled={busy||check.status!=="assessing"} onClick={()=>setOpen(!open)}>Correct check settings</button></div>{open&&<DraftForm busy={busy} onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);if(!window.confirm("Recalculate unmodified requirements and retained-stock expiry decisions, and mark all arrival lines for review? Existing quantity/price overrides and supplied stock are preserved."))return;const ok=await command("save_check_header",{check_id:check.id,check_date:String(f.get("check_date")),valid_until:String(f.get("valid_until")),crew:Number(f.get("crew")),job_type:String(f.get("job_type")),loyalty:f.has("loyalty"),reason:String(f.get("reason"))});if(ok){setOpen(false);setMessage("Check settings corrected. Review arrival quantities and expiry decisions again.");}}}><div className="workflow-form-grid"><label>Check date<input name="check_date" type="date" required defaultValue={check.check_date} onChange={e=>{if(e.target.value){const field=e.currentTarget.form?.elements.namedItem("valid_until") as HTMLInputElement|null;if(field)field.value=addMonths(e.target.value,12);}}}/></label><label>Coverage end<input name="valid_until" type="date" required defaultValue={check.valid_until}/></label><label>Crew<input name="crew" type="number" min="1" max="60" required defaultValue={check.crew}/></label><label>Job type<select name="job_type" defaultValue={check.job_type}>{["Routine Refill","Category Swap","Restructure","New Build"].map(s=><option key={s}>{s}</option>)}</select></label><label className="workflow-checkbox"><input name="loyalty" type="checkbox" defaultChecked={check.loyalty}/>Loyalty signed</label><label>Correction reason<input name="reason" required/></label></div><button className="primary" disabled={busy}>Save and reassess</button></DraftForm>}{message&&<p className="info">{message}</p>}</section>;
}
export default function CheckSetup({data,check,busy,command,onDirtyChange}:CheckPanelProps&{onDirtyChange:(dirty:boolean)=>void}){
 const template=data.kit_templates.find(t=>t.id===check.template_id);
 const client=data.clients.find(c=>c.id===check.client_id);
 const rates=data.pricing_rules?.filter(r=>r.framework===template?.framework&&r.category===template?.category&&r.crew_band===crewBand(check.crew))??[];
 const rule=rates.find(r=>r.job_type===check.job_type);
 const newBuildRate=rates.find(r=>r.job_type==="New Build")?.new_build_kit_price??null;
 const stored=check.attributes?.workflow as Record<string,unknown>|undefined;
 const defaults=workflowSchema.parse({assessor:check.attributes?.assessor??"",billing_name:client?.name??"",billing_address:client?.billing_address??"",...stored,finance:{standard_fee:rule?.standard_fee??null,loyalty_discount_percent:rule?.member_discount_percent??0,proceeds_credit_percent:rule?.proceeds_credit_percent??0,new_build_kit_price:rule?.new_build_kit_price??(check.job_type==="New Build"?newBuildRate:null),...(stored?.finance as object??{})}});
 const extrasDraft=useDraftHistory(defaults.finance.extras),[message,setMessage]=useState("");
 const {value:extras,edit:setExtras}=extrasDraft;
 const [formDirty,setFormDirty]=useState(false);
 const configDirty=formDirty||extrasDraft.dirty;
 useEffect(()=>{onDirtyChange(configDirty);},[configDirty,onDirtyChange]);
 useEffect(()=>()=>onDirtyChange(false),[onDirtyChange]);
 const financeLocked=check.status!=="assessing";
 const oxygenItems=data.check_items.filter(item=>item.check_id===check.id&&isOxygenSetLine(item));
 const savedOxygen=defaults.oxygen_pricing;
 const field=(name:string,label:string,value:unknown,type="text")=><label>{label}<input name={name} type={type} defaultValue={String(value??"")} min={type==="number"?0:undefined} step={type==="number"?"any":undefined}/></label>;
 const select=(name:string,label:string,value:string,options:string[])=><label>{label}<select name={name} aria-label={label} defaultValue={value}>{options.map(o=><option key={o}>{o}</option>)}</select></label>;
 function rateSelect(name:string,label:string,value:number|null|undefined,options:(number|null)[],format:(amount:number)=>string){
  return <label>{label}<select name={name} aria-label={label} defaultValue={value??""}>
   {Array.from(new Set([value??null,...options])).map(amount=><option key={amount??"unset"} value={amount??""}>{amount===null?"No rate selected":format(amount)}</option>)}
  </select></label>;
 }
 return <DraftForm busy={busy} className="panel workflow-panel" onDirtyChange={setFormDirty} onSubmit={async e=>{
  e.preventDefault();setMessage("");const form=new FormData(e.currentTarget),workflow={...defaults};
  for(const key of ["assessor","certificate_number","client_type","tva_status","delivery_location","billing_name","billing_address","vat_number","telemedical_customer","document_booklet"] as const)(workflow as Record<string,unknown>)[key]=String(form.get(key)??"");
  workflow.oxygen_bag_type=String(form.get("oxygen_bag_type")??"");
  if(!financeLocked&&oxygenItems.length){
   const action=String(form.get("oxygen_action")??"");
   workflow.oxygen_pricing=workflowSchema.shape.oxygen_pricing.parse({
    item_id:String(form.get("oxygen_item_id")??""),action,
    cylinder_1:action==="keep_or_test"?form.get("oxygen_test_1"):"none",
    cylinder_2:action==="keep_or_test"?form.get("oxygen_test_2"):"none",
   });
  }
  workflow.critical_equipment=["AED","Oxygen cylinder 1","Oxygen cylinder 2"].map((name,n)=>({name,present:String(form.get(`equipment_${n}_present`)) as "Yes"|"No"|"Unknown",model:String(form.get(`equipment_${n}_model`)??""),volume:n===0?"":String(form.get(`equipment_${n}_volume`)??""),expiry:String(form.get(`equipment_${n}_expiry`)??""),hydrotest:n===0?"":String(form.get(`equipment_${n}_hydrotest`)??""),notes:String(form.get(`equipment_${n}_notes`)??"")}));
  if(!financeLocked){const finance={...defaults.finance,extras};for(const key of ["standard_fee","assessment_fee_override","new_build_kit_price","loyalty_discount_percent","proceeds_credit_percent","goods_share_percent","goods_vat_percent","service_vat_percent","shipping_vat_percent","coolbox","shipping","handling"] as const){const v=String(form.get(key)??"");(finance as Record<string,unknown>)[key]=v===""?["standard_fee","assessment_fee_override","new_build_kit_price"].includes(key)?null:0:Number(v);}finance.job_proceeded=form.has("job_proceeded");finance.tax_reviewed=form.has("tax_reviewed");finance.pricing_reviewed=form.has("pricing_reviewed");finance.tax_notes=String(form.get("tax_notes")??"");workflow.finance=finance;}
  try{const parsed=workflowSchema.parse(workflow);if(parsed.finance.tax_reviewed&&[parsed.finance.goods_vat_percent,parsed.finance.service_vat_percent,parsed.finance.shipping_vat_percent].some(v=>v===0)&&!parsed.finance.tax_notes.trim())throw new Error("Record the reason for any zero VAT rate.");if(await command("save_check_setup",{check_id:check.id,workflow:parsed}))setMessage("Configuration saved.");}catch(err){setMessage(err instanceof Error?err.message:"Check configuration");}
 }}>
 <div className="section-heading"><div><h2>Check configuration</h2><p>{template?.name} · {check.crew} crew · band {crewBand(check.crew)} · {check.check_date} to {check.valid_until}</p></div></div>

 <section className="setup-section setup-administration" aria-label="Check details"><h3>Check details</h3><div className="workflow-form-grid">{field("assessor","Assessor",defaults.assessor)}{field("certificate_number","Certificate number / reference",defaults.certificate_number)}{select("telemedical_customer","Telemedical customer",defaults.telemedical_customer,["Unknown","Yes","No"])}{select("document_booklet","MMA booklet on board",defaults.document_booklet,["Unknown","Yes","No","Not interested"])}</div></section>
 <section className="setup-section setup-equipment" aria-label="Critical equipment"><h3>Critical equipment</h3>
 {!!oxygenItems.length&&<fieldset className="finance-settings" disabled={financeLocked||busy}>
  <legend>Oxygen pricing</legend>
  <div className="workflow-form-grid">
   <label>Oxygen set line<select name="oxygen_item_id" defaultValue={savedOxygen?.item_id||oxygenItems[0].id}>{oxygenItems.map(item=><option key={item.id} value={item.id}>{item.description} · {item.location}</option>)}</select></label>
   <label>Oxygen action<select name="oxygen_action" defaultValue={savedOxygen?.action??""}>
    <option value="">Choose an action</option><option value="keep_or_test">Keep existing set or test cylinders</option><option value="new_set">Complete new set with masks, regulator and bag (€775)</option>
   </select></label>
   {[1,2].map(index=><label key={index}>Cylinder {index} test<select name={`oxygen_test_${index}`} defaultValue={(index===1?savedOxygen?.cylinder_1:savedOxygen?.cylinder_2)??"none"}>
    <option value="none">No test</option><option value="test_40_month">40-month test (€355)</option><option value="hydro_test">Hydro test (€395)</option>
   </select></label>)}
  </div>
  <small>A complete new set includes the equipment shown above. Cylinder tests apply when keeping the existing set.</small>
 </fieldset>}
 <div className="workflow-form-grid">{field("oxygen_bag_type","Oxygen bag type",defaults.oxygen_bag_type)}</div><div className="equipment-grid">{["AED","Oxygen cylinder 1","Oxygen cylinder 2"].map((name,n)=>{const item=defaults.critical_equipment[n]??{name,present:"Unknown",model:"",volume:"",expiry:"",hydrotest:"",notes:""};return <fieldset key={name}><legend>{name}</legend><span className="badge">{equipmentStatus(item,new Date().toLocaleDateString("en-CA"))}</span>{select(`equipment_${n}_present`,"On board",item.present,["Unknown","Yes","No"])}{field(`equipment_${n}_model`,"Model / serial",item.model)}{n>0&&field(`equipment_${n}_volume`,"Cylinder volume (include units)",item.volume)}{field(`equipment_${n}_expiry`,"Expiry / service due",item.expiry,"date")}{n>0&&field(`equipment_${n}_hydrotest`,"Hydrotest due",item.hydrotest,"date")}{field(`equipment_${n}_notes`,"Notes / action",item.notes)}</fieldset>;})}</div></section>
 <section className="setup-section setup-billing" aria-label="Billing and delivery"><h3>Billing and delivery</h3><div className="check-tax-status">{select("tva_status","Vessel tax status",defaults.tva_status,["Unknown","COMMERCIAL","PRIVATE"])}<p>Confirm the vessel status before reviewing VAT or preparing a quote.</p></div><div className="workflow-form-grid">{field("billing_name","Billing name",defaults.billing_name)}{field("billing_address","Billing address",defaults.billing_address)}{field("vat_number","VAT number",defaults.vat_number)}{select("client_type","Client type",defaults.client_type,["Unknown","B2B","B2C"])}{field("delivery_location","Delivery location / country",defaults.delivery_location)}</div></section>
 <section className="setup-section setup-costs" aria-label="Cost analysis inputs"><h3>Cost analysis inputs</h3>{rule?.review_required&&<p className="info">The matching workbook rate is a suggestion that needs review.</p>}{financeLocked&&<p className="info">Pricing is frozen with the quote. Use Revise quote to change quantities or prices.</p>}
 <fieldset className="finance-settings" disabled={financeLocked||busy}><legend>Pricing and tax</legend><h4>Assessment fees and discounts</h4><div className="workflow-form-grid">{field("standard_fee","Standard assessment fee (€)",defaults.finance.standard_fee,"number")}{field("assessment_fee_override","Override final assessment fee (€; blank uses rules)",defaults.finance.assessment_fee_override,"number")}{rateSelect("loyalty_discount_percent","Loyalty discount (%)",defaults.finance.loyalty_discount_percent,[0,...rates.map(rate=>Number(rate.member_discount_percent))],amount=>amount+"%")}{field("proceeds_credit_percent","Proceeds credit after loyalty (%)",defaults.finance.proceeds_credit_percent,"number")}</div><h4>New build kit pricing</h4><div className="workflow-form-grid">{rateSelect("new_build_kit_price","New-build kit sell price (€)",defaults.finance.new_build_kit_price,[null,newBuildRate],amount=>new Intl.NumberFormat("en-IE",{style:"currency",currency:"EUR"}).format(amount))}{newBuildRate===null&&defaults.finance.new_build_kit_price===null&&<small>No new-build price is configured for this template and crew band.</small>}{field("goods_share_percent","Goods share of kit price (%)",defaults.finance.goods_share_percent,"number")}</div><h4>VAT rates and review notes</h4><div className="workflow-form-grid">{field("goods_vat_percent","Goods VAT (%)",defaults.finance.goods_vat_percent,"number")}{field("service_vat_percent","Service VAT (%)",defaults.finance.service_vat_percent,"number")}{field("shipping_vat_percent","Freight VAT (%)",defaults.finance.shipping_vat_percent,"number")}{field("tax_notes","Tax review notes / exemption basis",defaults.finance.tax_notes)}</div>
 <h4>Packaging and delivery charges</h4><div className="workflow-form-grid">{field("coolbox","Coolbox / packaging (€)",defaults.finance.coolbox,"number")}{field("shipping","Shipping (€)",defaults.finance.shipping,"number")}{field("handling","Handling (€)",defaults.finance.handling,"number")}</div>
 <label className="workflow-checkbox"><input name="job_proceeded" type="checkbox" defaultChecked={defaults.finance.job_proceeded}/>Price the full job as proceeding (fee credit applies; separate from client approval)</label>
 <label className="workflow-checkbox"><input name="pricing_reviewed" type="checkbox" defaultChecked={defaults.finance.pricing_reviewed}/>Assessment rates and any new-build price reviewed</label><label className="workflow-checkbox"><input name="tax_reviewed" type="checkbox" defaultChecked={defaults.finance.tax_reviewed}/>Goods, service and freight tax treatment reviewed</label>
 <h3 className="workflow-subheading">Supplementary goods / services</h3>{!financeLocked&&<DraftActions {...extrasDraft} busy={busy} label="Supplementary lines draft" />}{extras.map((extra,n)=><div className="extra-row" key={extra.id}><input aria-label="Extra description" value={extra.description} placeholder="Description" onChange={e=>setExtras(extras.map((x,k)=>k===n?{...x,description:e.target.value}:x))}/><select aria-label="Extra type" value={extra.kind} onChange={e=>setExtras(extras.map((x,k)=>k===n?{...x,kind:e.target.value as typeof extra.kind}:x))}>{["goods","service","shipping"].map(v=><option key={v}>{v}</option>)}</select><input aria-label="Extra quantity" type="number" min="0" value={extra.quantity} onChange={e=>setExtras(extras.map((x,k)=>k===n?{...x,quantity:Number(e.target.value)}:x))}/><input aria-label="Extra unit price" type="number" step=".01" min="0" value={extra.unit_price} onChange={e=>setExtras(extras.map((x,k)=>k===n?{...x,unit_price:Number(e.target.value)}:x))}/><button type="button" className="secondary" onClick={()=>setExtras(extras.filter((_,k)=>k!==n))}>Remove</button></div>)}<button type="button" className="secondary" onClick={()=>setExtras([...extras,{id:crypto.randomUUID(),description:"",kind:"goods",quantity:1,unit_price:0}])}>Add supplementary line</button></fieldset></section>
 {message&&<p className="info" role="status">{message}</p>}<div className="panel-footer"><button className="primary" disabled={busy}>Save configuration</button></div>
 </DraftForm>;
}
