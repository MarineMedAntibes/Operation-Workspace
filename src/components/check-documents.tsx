"use client";
import DraftForm from "./draft-form";
import { useState } from "react";
import type { CheckPanelProps } from "./check-setup";
import { checkItemsInWorkbookOrder } from "@/lib/workbook-order";
import { activeBatches, expiryText, lineSlots, parseExpiryMonth } from "@/lib/check-workflow";
import { euros } from "@/lib/rules";
import type { LegacyItem, Workspace } from "@/lib/types";
import type { CheckPdfType } from "@/lib/check-pdf";
import { replacedItemHeaders, replacedItemRows } from "@/lib/check-document-data";

export function downloadCsv(filename:string,rows:unknown[][]){
 const text="\ufeff"+rows.map(row=>row.map(value=>{let s=String(value??"");if(/^[=+@\-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}).join(",")).join("\r\n");
 const url=URL.createObjectURL(new Blob([text],{type:"text/csv;charset=utf-8"})),a=document.createElement("a");a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function downloadDocument(data:Workspace,checkId:string,format:"xlsx"|"pdf",sheet:CheckPdfType|"all",demo:boolean) {
 let blob:Blob;
 if (demo) {
  if (format!=="pdf" || sheet==="all") throw new Error("Sign in to download the original Excel workbook.");
  const {buildCheckPdf,checkPrintAssets}=await import("@/lib/check-pdf");
  const imageBytes=async(path:string)=>{
   const response=await fetch(path);
   if(!response.ok)throw new Error("Unable to load the PDF branding.");
   return new Uint8Array(await response.arrayBuffer());
  };
  const [logo,qr]=await Promise.all([imageBytes(checkPrintAssets.logo),
   sheet==="directory"?imageBytes(checkPrintAssets.qr):undefined]);
  blob=new Blob([new Uint8Array(await buildCheckPdf(data,checkId,sheet,{logo,qr}))],{type:"application/pdf"});
 } else {
  const params=new URLSearchParams({check_id:checkId,format,sheet});
  const response=await fetch(`/api/check-documents?${params}`);
  if(!response.ok){const result=await response.json();throw new Error(result.error??"Export failed");}
  blob=await response.blob();
 }
 const check=data.kit_checks.find(row=>row.id===checkId);
 const vessel=data.vessels.find(row=>row.id===check?.vessel_id)?.name??"kit";
 const url=URL.createObjectURL(blob),link=document.createElement("a");
 link.href=url;
 link.download=`${vessel}-${sheet==="all"?"workbook":sheet}${sheet==="certificate"?"-draft":""}.${format}`;
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function CheckPdfButton({data,checkId,sheet,demo,label}:{data:Workspace;checkId:string;sheet:CheckPdfType;demo:boolean;label:string}){
 const [loading,setLoading]=useState(false),[error,setError]=useState("");
 return <div><button className="secondary" disabled={loading} onClick={async()=>{
  setLoading(true);setError("");
  try{await downloadDocument(data,checkId,"pdf",sheet,demo);}
  catch(cause){setError(cause instanceof Error?cause.message:"Export failed.");}
  finally{setLoading(false);}
 }}>{loading?"Preparing PDF…":label}</button>{error&&<p className="error" role="alert">{error}</p>}</div>;
}
export function ReplacedItems({data,check,demo=false}:CheckPanelProps&{demo?:boolean}){
 const rows=replacedItemRows(data,check.id),headers=replacedItemHeaders;
 return <section className="panel workflow-panel"><div className="section-heading"><div><h2>Replaced items</h2><p>Removed stock and planned replacement quantities, using this check’s saved prices.</p></div><div className="template-actions"><CheckPdfButton data={data} checkId={check.id} sheet="replaced" demo={demo} label="Download replaced items PDF"/><button className="secondary" onClick={()=>downloadCsv("replaced-items.csv",[headers,...rows])}>Download CSV</button></div></div><div className="table-wrap"><table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((row,n)=><tr key={n}>{row.map((v,k)=><td key={k}>{k>=7?euros(Number(v)):v}</td>)}</tr>)}</tbody></table></div></section>;
}
export function LegacyItems({data,check,busy,command}:CheckPanelProps){
 const [editing,setEditing]=useState<LegacyItem|null>(null),[message,setMessage]=useState(""),[saveCount,setSaveCount]=useState(0);
 const records=data.legacy_items?.filter(i=>i.check_id===check.id)??[];
 return <section className="panel workflow-panel"><div className="section-heading"><div><h2>Legacy / non-regulated items</h2><p>Attached to this check, separate from the regulated kit requirements. These items do not satisfy a regulated line automatically.</p></div></div><DraftForm busy={busy} locked={check.status==="complete"} key={(editing?.id??"new")+saveCount} onSubmit={async e=>{e.preventDefault();const element=e.currentTarget,form=new FormData(element);try{const no_expiry=form.has("no_expiry");const payload={check_id:check.id,...(editing?{item_id:editing.id}:{}),description:String(form.get("description")),quantity:Number(form.get("quantity")),expiry:no_expiry?"":parseExpiryMonth(String(form.get("expiry"))),no_expiry,location:String(form.get("location")??""),notes:String(form.get("notes")??"")};if(await command("save_legacy_item",payload)){setEditing(null);setSaveCount(n=>n+1);setMessage("Legacy item saved.");}}catch(err){setMessage(err instanceof Error?err.message:"Check entry");}}}>
 <fieldset disabled={busy||check.status==="complete"}><div className="workflow-form-grid">{[["description","Description",editing?.description??"","text"],["quantity","Quantity",editing?.quantity??1,"number"],["expiry","Expiry MM/YY or MM/YYYY",expiryText(editing?.expiry??null),"text"],["location","Bag / location",editing?.location??"","text"],["notes","Notes / source",editing?.notes??"","text"]].map(([name,label,value,type])=><label key={String(name)}>{label}<input name={String(name)} type={String(type)} defaultValue={String(value)} required={name==="description"||name==="quantity"} min={type==="number"?0:undefined}/></label>)}</div><label className="workflow-checkbox"><input name="no_expiry" type="checkbox" defaultChecked={editing?.no_expiry??false}/>No expiry (NED)</label><button className="primary">{editing?"Save changes":"Add legacy item"}</button>{editing&&<button type="button" className="secondary" onClick={()=>setEditing(null)}>Cancel edit</button>}</fieldset></DraftForm>{message&&<p className="info" role="status">{message}</p>}
 <div className="table-wrap"><table><thead><tr><th>Item</th><th>Qty</th><th>Expiry</th><th>Location / notes</th><th>Action</th></tr></thead><tbody>{records.map(i=><tr key={i.id}><td>{i.description}</td><td>{i.quantity}</td><td>{i.no_expiry?"NED":expiryText(i.expiry)}</td><td>{i.location}<small>{i.notes}</small></td><td>{check.status!=="complete"&&<><button className="secondary" onClick={()=>setEditing(i)}>Edit</button><button className="text-button" disabled={busy} onClick={()=>{if(window.confirm(`Remove ${i.description} from this check?`))void command("delete_legacy_item",{check_id:check.id,item_id:i.id});}}>Remove</button></>}</td></tr>)}</tbody></table></div>
 </section>;
}
export function DocumentsPanel({data,check,demo=false}:CheckPanelProps&{demo?:boolean}){
 const [status,setStatus]=useState(""),[loading,setLoading]=useState(false);
 const items=checkItemsInWorkbookOrder(data,check.id);
 const hasExtraExpiry=items.some(item=>lineSlots(activeBatches(data,item,"arrival")).length>2||
  lineSlots(activeBatches(data,item,"supply")).length>2);
 function downloadStock(){
  const rows=items.flatMap(item=>data.batches.filter(batch=>batch.check_item_id===item.id&&!batch.voided_at)
   .map(batch=>[item.attributes?.item_id||item.source_code,item.description,item.location,batch.kind,batch.quantity,batch.no_expiry?"NED":batch.expiry]));
  downloadCsv("kit-stock-expiries.csv",[["Item ID","Item","Bag","Stock status","Packs","Expiry"],...rows]);
 }
 async function downloadWorkbook(){
  setStatus("");setLoading(true);
  try{await downloadDocument(data,check.id,"xlsx","all",demo);}
  catch(err){setStatus(err instanceof Error?err.message:"Unable to export");}
  finally{setLoading(false);}
 }
 return <section className="panel workflow-panel"><div className="section-heading"><div><h2>Check documents</h2><p>Download print-ready PDFs or the original-format Excel workbook.</p></div></div><p className="info">Certificates are exported as DRAFT / NOT ISSUED. Review and sign the certificate in your approved process. Downloading does not issue or sign a certificate.</p><div className="workflow-actions"><button className="primary" disabled={loading} onClick={()=>void downloadWorkbook()}>Download complete Excel workbook</button>{([["directory","Kit directory PDF"],["certificate","Draft certificate PDF"],["replaced","Replaced items PDF"]] as const).map(([sheet,label])=><CheckPdfButton key={sheet} data={data} checkId={check.id} sheet={sheet} demo={demo} label={label}/>)}</div>{hasExtraExpiry&&<div className="workflow-actions"><p>The original workbook has two expiry columns per stage. This check has additional expiry groups.</p><button className="secondary" onClick={downloadStock}>Download all stock expiries (CSV)</button></div>}{status&&<p className="error" role="alert">{status}</p>}<details><summary>What is included?</summary><p>Configuration, reconciliation, arrival, cost analysis, quote and invoice, pick and fill, directory, draft certificate, replaced items, forecast and the attached legacy-items sheet. An export stops with an explanation if a custom line cannot be mapped to the original layout; it will not silently omit it.</p></details></section>;
}
