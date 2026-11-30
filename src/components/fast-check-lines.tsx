"use client";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Workspace, KitCheck, CheckItem } from "@/lib/types";
import type { Action } from "@/lib/commands";
import { activeBatches, lineSlots, parseExpiryMonth, expiryText, type StockSlot } from "@/lib/check-workflow";
import { checkItemsInWorkbookOrder } from "@/lib/workbook-order";
import { quantities, keepExisting, validSupplyExpiry } from "@/lib/rules";
import { DraftActions, useDraftHistory } from "./draft-history";
import { bagColour } from "@/lib/bag-colour";

type Props={data:Workspace;check:KitCheck;phase:"arrival"|"supply";busy:boolean;command:(action:Action,payload:Record<string,unknown>)=>Promise<boolean|undefined>;edit:(item:CheckItem)=>void;serverError?:string};
type Draft={quantity:string;expiry:string;no_expiry:boolean};
function Line({data,check,item,phase,busy,command,edit,serverError,onFocus}:Props&{item:CheckItem;onFocus:()=>void}){
 const batches=activeBatches(data,item,phase), token=batches.map(b=>b.id).sort().join();
 const history=useDraftHistory<Draft[]>([]),[error,setError]=useState("");
 const {value:slots,edit:setSlots,reset}=history;
 const [saving,setSaving]=useState(false),[savedAutomatically,setSavedAutomatically]=useState(false);
 const autoAttempt=useRef("");
 useEffect(()=>{const found=lineSlots(batches);reset([0,1,2].map(n=>({quantity:String(found[n]?.quantity??0),expiry:expiryText(found[n]?.expiry??null),no_expiry:found[n]?.no_expiry??item.attributes?.ned===true})));},[token,item.id,phase]); // Reload only when persisted batches change.
 const q=quantities(item,data.batches), locked=phase==="arrival"?check.status!=="assessing":check.status!=="packing";
 const ready=phase==="arrival"?item.assessment_state!=="unreviewed":q.outstanding===0&&item.assessment_state!=="unreviewed";
 const savedGroups=lineSlots(batches);
 function parsedSlots(automatic:boolean):StockSlot[] {
  return slots.map(slot=>{
   const quantity=Number(slot.quantity);
   if (!Number.isInteger(quantity)||quantity<0||quantity>100000) throw new Error("Enter whole pack quantities.");
   if (!quantity) {
    if (automatic&&slot.expiry.trim()) throw new Error("Enter the pack quantity for each expiry.");
    return {quantity:0,expiry:"",no_expiry:false};
   }
   return {quantity,expiry:slot.no_expiry?"":parseExpiryMonth(slot.expiry),no_expiry:slot.no_expiry};
  });
 }
 async function save(advance=false,automatic=false) {
  if(locked||busy||saving||slots.length!==3)return;
  if(savedGroups.length>3&&(automatic||!window.confirm("Replace the existing expiry groups with these three slots? Previous entries will remain in the audit history.")))return;
  let parsed:StockSlot[];
  try {
   parsed=parsedSlots(automatic);
  } catch (err) {
   if(!automatic)setError(err instanceof Error?err.message:"Check entry");
   return;
  }
  if(automatic){
   if(!parsed.some(slot=>slot.quantity>0))return;
   const attempt=token+JSON.stringify(parsed);
   if(autoAttempt.current===attempt)return;
   autoAttempt.current=attempt;
  }
  setSaving(true);setError("");setSavedAutomatically(false);
  try {
   const ok=await command("save_line_slots",{item_id:item.id,phase,slots:parsed,expected_batch_ids:batches.map(b=>b.id),
    expected_valid_until:check.valid_until,expected_required_packs:Number(item.required_packs),reviewed:true,
    notes:automatic?"Autosaved stock entry":""});
   if(ok===undefined){if(automatic)autoAttempt.current="";return;}
   if(!ok){setError("Could not save. Check the message above.");return;}
   reset(slots);
   setSavedAutomatically(automatic);
   if(advance){
    const visible=Array.from(document.querySelectorAll<HTMLElement>("[data-fast-row]")).filter(row=>!row.closest("[hidden]"));
    const next=visible[visible.findIndex(row=>row.dataset.fastRow===item.id)+1]?.dataset.fastRow;
    if(next)requestAnimationFrame(()=>document.querySelector<HTMLInputElement>(`[data-fast-row="${CSS.escape(next)}"] input[type=number]`)?.focus());
   }
  }finally{setSaving(false);}
 }
 useEffect(()=>{
  if(!history.dirty||locked||busy||saving)return;
  const timer=window.setTimeout(()=>void save(false,true),900);
  return()=>window.clearTimeout(timer);
 },[history.dirty,locked,busy,saving,slots,token,check.valid_until,item.required_packs]);
 useEffect(()=>{
  if(!history.dirty)return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
  window.addEventListener("beforeunload",warn);
  return()=>window.removeEventListener("beforeunload",warn);
 },[history.dirty]);
 return <article style={item.attributes?.bag_colour ? { borderInlineStartColor: bagColour(item) } : undefined} data-fast-row={item.id} onFocus={onFocus} className={`fast-line ${ready?"line-ready":"line-open"}`}><header><div><span className="item-code">{String(item.attributes?.item_id || item.source_code)}</span><h3>{item.description}</h3><div className="check-pack-breakdown"><small>Pack breakdown</small><p>{item.pack_description || "Not set"}</p></div>{item.attributes?.requirement_unknown?<p className="error">Required quantity is unknown. Use the line editor to confirm it.</p>:null}{item.attributes?.price_missing?<p className="info">Sell price needs review in the line editor.</p>:null}</div><span className={`complete-flag ${ready?"is-complete":"is-open"}`}>{ready?phase==="arrival"?"ASSESSED":"PACKED":phase==="arrival"?"TO CHECK":"TO PACK"}</span></header>
 <div className="line-metrics"><span>Required <b>{item.required_packs}</b></span><span>Kept <b>{q.kept}</b></span><span>To add <b>{q.needed}</b></span><span>Still to pack <b>{q.outstanding}</b></span></div>
 {!locked&&<DraftActions {...history} busy={busy} onSave={()=>void save()} label="Stock line draft" />}
 {savedAutomatically&&!history.dirty&&<small role="status">Autosaved</small>}
 <div className="expiry-slots">{slots.map((slot,index)=>{let decision="";try{if(Number(slot.quantity)>0){const expiry=slot.no_expiry?null:parseExpiryMonth(slot.expiry);decision=phase==="arrival"?(keepExisting(expiry,slot.no_expiry,check.valid_until)?"KEEP":"REMOVE"):(validSupplyExpiry(expiry,slot.no_expiry,check.valid_until)?"COVERS WINDOW":"SHORT EXPIRY");}}catch{decision="ENTER EXPIRY";}return <fieldset key={index} disabled={locked||saving} onKeyDown={e=>{if((e.key==="Enter"||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="s"))&&!e.defaultPrevented){e.preventDefault();void save(e.key==="Enter");}}}><legend>Expiry {index+1}</legend><label>Packs<input aria-label={`${item.description} packs ${index+1}`} type="number" min="0" step="1" value={slot.quantity} onChange={e=>setSlots(slots.map((s,n)=>n===index?{...s,quantity:e.target.value}:s))}/></label><label>MM/YY or MM/YYYY<input aria-label={`${item.description} expiry ${index+1}`} placeholder="02/28" disabled={slot.no_expiry} value={slot.expiry} onChange={e=>setSlots(slots.map((s,n)=>n===index?{...s,expiry:e.target.value}:s))} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void save(true);}}}/></label><label className="checkbox-label"><input type="checkbox" checked={slot.no_expiry} onChange={e=>setSlots(slots.map((s,n)=>n===index?{...s,no_expiry:e.target.checked,expiry:e.target.checked?"":s.expiry}:s))}/>NED</label><strong className={decision==="REMOVE"||decision==="SHORT EXPIRY"?"expiry-remove":"expiry-keep"}>{decision}</strong></fieldset>;})}</div>
 {lineSlots(batches).length>3&&<details open><summary>More than three existing expiry groups ? review before saving</summary>{lineSlots(batches).map((s,n)=><p key={n}>{s.quantity} packs ? {s.no_expiry?"NED":expiryText(s.expiry)}</p>)}</details>}
 {Array.isArray(item.attributes?.issues)&&item.attributes.issues.length>0&&<details><summary>Source notes ({item.attributes.issues.length})</summary>{item.attributes.issues.map((issue,n)=><p key={n}>{String(issue)}</p>)}</details>}
 {error&&<p className="error" role="alert">{serverError||error}</p>}<footer>{!locked&&<><button className="primary" disabled={busy} onClick={()=>void save(true)}>{phase==="arrival"?"Save & next":"Save packing & next"}</button><button className="secondary" disabled={busy} onClick={()=>edit(item)}>{phase==="supply"?"Substitute":"Substitute / quantity / price"}</button>{phase==="arrival"&&<button className="secondary" disabled={busy} onClick={()=>command("set_kill_line",{item_id:item.id,kill_line:!item.kill_line})}>{item.kill_line?"Restore restocking":"No restock / kill line"}</button>}</>}<small>{phase==="arrival"?"Valid entries save and mark the line checked. Use Save & next to record zero stock.":"Valid entries save the total supplied packs for this line."}</small></footer></article>;
}
export default function FastCheckLines(props:Props){
 const [search,setSearch]=useState(""),[openOnly,setOpenOnly]=useState(false),[bag,setBag]=useState("");
 const [focused,setFocused]=useState("");
 const [collapsed,setCollapsed]=useState(new Set<string>());
 const lines=checkItemsInWorkbookOrder(props.data,props.check.id),bags=[...new Set(lines.map(i=>i.location))];
 const visible=lines.filter(i=>(!bag||i.location===bag)&&`${i.description} ${i.attributes?.item_id??""} ${i.source_code} ${i.location} ${i.pack_description}`.toLowerCase().includes(search.toLowerCase())&&(!openOnly||focused===i.id||(props.phase==="arrival"?i.assessment_state==="unreviewed":quantities(i,props.data.batches).outstanding>0)));
 const groups=new Map<string,CheckItem[]>();
 for(const item of visible){
  const group=groups.get(item.location)??[];
  group.push(item);
  groups.set(item.location,group);
 }
 function toggleBag(location:string){
  setCollapsed(previous=>{
   const next=new Set(previous);
   if(!next.delete(location)) next.add(location);
   return next;
  });
 }
 const complete=lines.filter(i=>props.phase==="arrival"?i.assessment_state!=="unreviewed":quantities(i,props.data.batches).outstanding===0&&i.assessment_state!=="unreviewed").length;
 return <section className="fast-check"><div className="fast-toolbar"><h2>{props.phase==="arrival"?"Arrival check":"Pick & fill"} <span>{complete} / {lines.length} complete</span></h2><progress value={complete} max={lines.length||1}/><div><input aria-label="Find kit item" placeholder="Find item ID, name or bag…" value={search} onChange={e=>{setSearch(e.target.value);setCollapsed(new Set());}}/><select aria-label="Bag" value={bag} onChange={e=>{setBag(e.target.value);setCollapsed(new Set());}}><option value="">All bags in Excel order</option>{bags.map(b=><option key={b}>{b}</option>)}</select><label><input type="checkbox" checked={openOnly} onChange={e=>setOpenOnly(e.target.checked)}/>Only incomplete</label><button className="secondary" onClick={()=>setCollapsed(new Set())} disabled={![...groups.keys()].some(location=>collapsed.has(location))}>Expand all bags</button><button className="secondary" onClick={()=>setCollapsed(new Set(groups.keys()))} disabled={[...groups.keys()].every(location=>collapsed.has(location))}>Collapse all bags</button></div></div>
 {[...groups].map(([location,items])=><section className="check-bag" key={location}>
  <h2 className="check-bag-heading" style={{borderInlineStartColor:bagColour(items[0])}}>
   <button type="button" className="template-bag-toggle" aria-expanded={!collapsed.has(location)} onClick={()=>toggleBag(location)}>
    <span className="template-bag-chevron" aria-hidden="true">{collapsed.has(location)?<ChevronRight size={24} strokeWidth={2.5}/>:<ChevronDown size={24} strokeWidth={2.5}/>}</span>
    <span className="bag-colour-swatch" style={{backgroundColor:bagColour(items[0])}} aria-hidden="true"/>
    <strong>{location||"Unassigned bag"}</strong><small>{items.length} {items.length===1?"line":"lines"}</small>
   </button>
  </h2>
  <div hidden={collapsed.has(location)}>{items.map(item=><Line key={`${props.phase}:${item.id}`} {...props} item={item} onFocus={()=>setFocused(item.id)}/>)}</div>
 </section>)}{props.phase==="supply"&&props.check.status==="packing"&&<button className="primary" disabled={props.busy||complete!==lines.length} onClick={()=>props.command("finish",{check_id:props.check.id})}>Finish medical packing</button>}</section>;
}
