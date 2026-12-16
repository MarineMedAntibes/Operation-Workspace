"use client";
import { useEffect, useRef, useState } from "react";
import type { Workspace, KitCheck, CheckItem } from "@/lib/types";
import type { Action } from "@/lib/commands";
import { activeBatches, lineSlots, parseExpiryMonth, expiryText, type StockSlot } from "@/lib/check-workflow";
import { checkItemsInWorkbookOrder } from "@/lib/workbook-order";
import { quantities, keepExisting, validSupplyExpiry, matchesKitLine } from "@/lib/rules";
import { DraftActions, useDraftHistory } from "./draft-history";
import { bagColour } from "@/lib/bag-colour";
import { useBulkLineSelection } from "./bulk-line-selection";

type Props={data:Workspace;check:KitCheck;phase:"arrival"|"supply";busy:boolean;command:(action:Action,payload:Record<string,unknown>)=>Promise<boolean|undefined>;edit:(item:CheckItem)=>void;openOxygenDetails?:()=>void;serverError?:string};
type Draft={quantity:string;expiry:string;no_expiry:boolean};
function Line({data,check,item,phase,busy,command,edit,serverError,onAdvance,onDirtyChange}:Props&{item:CheckItem;onAdvance:()=>void;onDirtyChange:(dirty:boolean)=>void}){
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
   if(advance)onAdvance();
  }finally{setSaving(false);}
 }
 useEffect(()=>{
  if(!history.dirty||locked||busy||saving)return;
  const timer=window.setTimeout(()=>void save(false,true),900);
  return()=>window.clearTimeout(timer);
 },[history.dirty,locked,busy,saving,slots,token,check.valid_until,item.required_packs]);
 useEffect(()=>{onDirtyChange(history.dirty);},[history.dirty,onDirtyChange]);
 useEffect(()=>()=>onDirtyChange(false),[onDirtyChange]);
 useEffect(()=>{
  if(!history.dirty)return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
  window.addEventListener("beforeunload",warn);
  return()=>window.removeEventListener("beforeunload",warn);
 },[history.dirty]);
 return <article style={item.attributes?.bag_colour ? { borderInlineStartColor: bagColour(item) } : undefined} data-fast-row={item.id} className={`fast-line ${ready?"line-ready":"line-open"}`}><header><div><span className="item-code">{String(item.attributes?.item_id || item.source_code)}</span><h3>{item.description}</h3><p className="guided-bag-label"><span className="bag-colour-swatch" aria-hidden="true" style={{backgroundColor:bagColour(item)}}/>{item.location||"Unassigned bag"}</p><div className="check-pack-breakdown"><small>Pack breakdown</small><p>{item.pack_description || "Not set"}</p></div>{item.attributes?.requirement_unknown?<p className="error">Required quantity is unknown. Use the line editor to confirm it.</p>:null}{item.attributes?.price_missing?<p className="info">Sell price needs review in the line editor.</p>:null}</div><span className={`complete-flag ${ready?"is-complete":"is-open"}`}>{ready?phase==="arrival"?"ASSESSED":"PACKED":phase==="arrival"?"TO CHECK":"TO PACK"}</span></header>
 <div className="line-metrics"><span>Required <b>{item.required_packs}</b></span><span>Kept <b>{q.kept}</b></span><span>To add <b>{q.needed}</b></span><span>Still to pack <b>{q.outstanding}</b></span></div>
 {!locked&&<DraftActions {...history} busy={busy} onSave={()=>void save()} label="Stock line draft" />}
 {savedAutomatically&&!history.dirty&&<small role="status">Autosaved</small>}
 <div className="expiry-slots">{slots.map((slot,index)=>{let decision="";try{if(Number(slot.quantity)>0){const expiry=slot.no_expiry?null:parseExpiryMonth(slot.expiry);decision=phase==="arrival"?(keepExisting(expiry,slot.no_expiry,check.valid_until)?"KEEP":"REMOVE"):(validSupplyExpiry(expiry,slot.no_expiry,check.valid_until)?"COVERS WINDOW":"SHORT EXPIRY");}}catch{decision="ENTER EXPIRY";}return <fieldset key={index} disabled={locked||saving} onKeyDown={e=>{if((e.key==="Enter"||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="s"))&&!e.defaultPrevented){e.preventDefault();void save(e.key==="Enter");}}}><legend>Expiry {index+1}</legend><label>Packs<input aria-label={`${item.description} packs ${index+1}`} type="number" min="0" step="1" value={slot.quantity} onChange={e=>setSlots(slots.map((s,n)=>n===index?{...s,quantity:e.target.value}:s))}/></label><label>MM/YY or MM/YYYY<input aria-label={`${item.description} expiry ${index+1}`} placeholder="02/28" disabled={slot.no_expiry} value={slot.expiry} onChange={e=>setSlots(slots.map((s,n)=>n===index?{...s,expiry:e.target.value}:s))} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void save(true);}}}/></label><label className="checkbox-label"><input type="checkbox" checked={slot.no_expiry} onChange={e=>setSlots(slots.map((s,n)=>n===index?{...s,no_expiry:e.target.checked,expiry:e.target.checked?"":s.expiry}:s))}/>NED</label><strong className={decision==="REMOVE"||decision==="SHORT EXPIRY"?"expiry-remove":"expiry-keep"}>{decision}</strong></fieldset>;})}</div>
 {lineSlots(batches).length>3&&<details open><summary>More than three existing expiry groups ? review before saving</summary>{lineSlots(batches).map((s,n)=><p key={n}>{s.quantity} packs ? {s.no_expiry?"NED":expiryText(s.expiry)}</p>)}</details>}
 {Array.isArray(item.attributes?.issues)&&item.attributes.issues.length>0&&<details><summary>Source notes ({item.attributes.issues.length})</summary>{item.attributes.issues.map((issue,n)=><p key={n}>{String(issue)}</p>)}</details>}
 {error&&<p className="error" role="alert">{serverError||error}</p>}<footer>{!locked&&<><button className="primary" disabled={busy} onClick={()=>void save(true)}>{phase==="arrival"?"Save & next":"Save packing & next"}</button><button className="secondary" disabled={busy} onClick={()=>edit(item)}>{phase==="supply"?"Substitute":"Substitute / quantity / price"}</button>{phase==="arrival"&&<button className="secondary" disabled={busy} onClick={()=>command("set_kill_line",{item_id:item.id,kill_line:!item.kill_line})}>{item.kill_line?"Restore restocking":"No restock / kill line"}</button>}</>}<small>{phase==="arrival"?"Valid entries save and mark the line checked. Use Save & next to record zero stock.":"Valid entries save the total supplied packs for this line."}</small></footer></article>;
}
export default function FastCheckLines(props:Props){
 const [selected,setSelected]=useState("");
 const [search,setSearch]=useState("");
 const [bag,setBag]=useState<string|null>(null);
 const [dirty,setDirty]=useState(false);
 const bulk=useBulkLineSelection();
 const lines=checkItemsInWorkbookOrder(props.data,props.check.id);
 const templates=new Map(props.data.template_items.map(item=>[item.id,item]));
 const groupNames=["Medication","Equipment","Unclassified"] as const;
 const groups=new Map<string,CheckItem[]>(groupNames.map(name=>[name,[]]));
 for(const item of lines){
  const source=templates.get(item.template_item_id);
  const labels=[item.attributes?.item_type,item.attributes?.item_id,item.source_code,
   source?.attributes.item_type,source?.attributes.item_id,source?.source_code];
  const tag=labels.map(value=>String(value??"").match(/\[([ME])\](?=\s*(?:\||$))/i)?.[1]?.toUpperCase()).find(Boolean);
  groups.get(tag==="M"?"Medication":tag==="E"?"Equipment":"Unclassified")!.push(item);
 }
 const order=[...groups.values()].flat();
 const bags=new Map<string,CheckItem[]>();
 for(const item of lines){
  const group=bags.get(item.location)??[];
  group.push(item);
  bags.set(item.location,group);
 }
 const bagOrder=bag===null?order:bags.get(bag)??order;
 const isComplete=(item:CheckItem)=>item.assessment_state!=="unreviewed"&&
  (props.phase==="arrival"||quantities(item,props.data.batches).outstanding===0);
 const current=bagOrder.find(item=>item.id===selected)??bagOrder.find(item=>!isComplete(item))??bagOrder[0];
 const index=bagOrder.findIndex(item=>item.id===current?.id);
 const currentGroup=[...groups.entries()].find(([,items])=>items.some(item=>item.id===current?.id))?.[0];
 const nextUnchecked=bagOrder.slice(index+1).find(item=>!isComplete(item))??bagOrder.slice(0,index).find(item=>!isComplete(item));
 const complete=order.filter(isComplete).length;
 const searching=!!search.trim();
 const options=(searching?order:bagOrder).filter(item=>matchesKitLine(search,item.description,item.attributes?.item_id,item.source_code,item.location));
 const navigationLocked=props.busy||dirty||bulk.running;
 const canBulkEdit=props.phase==="arrival"&&props.check.status==="assessing";
 const selectedItems=order.filter(item=>bulk.ids.includes(item.id));
 async function changeSelectedItems(exclude:boolean){
  if(!canBulkEdit||navigationLocked)return;
  const pending=selectedItems.filter(item=>exclude ? item.assessment_state!=="not_applicable" : item.assessment_state==="unreviewed");
  if(!pending.length)return;
  if(!window.confirm(exclude
    ? `Mark ${pending.length} selected items as not applicable to this check? They will remain in the check history.`
    : `Confirm that you checked the stock and expiry details for ${pending.length} selected items? Items with no stock entered will count as having zero stock.`))return;
  await bulk.apply(pending,async items=>{
   const saved: string[]=[];
   for(const item of items){
    if(!await props.command("mark_assessed",{item_id:item.id,state:exclude?"not_applicable":"reviewed"}))break;
    saved.push(item.id);
   }
   return saved;
  });
 }
 function go(item:CheckItem|undefined){
  if(!item)return;
  if(bag!==null&&item.location!==bag)setBag(item.location);
  setSelected(item.id);
  setSearch("");
  setDirty(false);
 }
 useEffect(()=>{
  if(current&&!selected)setSelected(current.id);
 },[current,selected]);
 return <section className="fast-check guided-check">
  <div className="fast-toolbar">
   <h2>{props.phase==="arrival"?"Arrival check":"Pick & fill"} <span>{complete} / {order.length} complete</span></h2>
   <progress aria-label="Kit check progress" value={complete} max={order.length||1}/>
   <div role="group" aria-label="Kit item groups">
    {[...groups.entries()].filter(([,items])=>items.length).map(([name,items])=><button key={name} type="button"
     className={currentGroup===name?"primary":"secondary"} aria-pressed={currentGroup===name} disabled={navigationLocked}
     onClick={()=>go(items.find(item=>!isComplete(item))??items[0])}>
     {name} {items.filter(isComplete).length}/{items.length}
    </button>)}
   </div>
   <section className="kit-bag-picker" aria-label="Kit bags">
    <h3>Kit bags</h3>
    <div className="kit-bag-cards">
     <button type="button" className="secondary kit-bag-card" aria-pressed={bag===null} disabled={navigationLocked} onClick={()=>{setBag(null);setSearch("");}}>
      <strong>All bags</strong><small>{complete} of {order.length} complete</small>
     </button>
     {[...bags].map(([location,items])=><button type="button" key={location} className="secondary kit-bag-card" aria-pressed={bag===location} disabled={navigationLocked}
      onClick={()=>{go(items.find(item=>!isComplete(item))??items[0]);setBag(location);}}>
      <strong><span className="bag-colour-swatch" style={{backgroundColor:bagColour(items[0])}} aria-hidden="true" /><span>{location||"Unassigned bag"}</span></strong>
      <small>{items.filter(isComplete).length} of {items.length} complete</small>
     </button>)}
    </div>
   </section>
   <div className="guided-jump">
    <div>
     <label>Find an item<input aria-label="Find kit item" placeholder="Item ID, name or bag" value={search} onChange={e=>setSearch(e.target.value)}
      onKeyDown={e=>{
       if(e.key==="Escape")setSearch("");
       if(e.key==="Enter"&&searching&&options.length===1&&!navigationLocked)go(options[0]);
      }}/></label>
     {searching&&<div className="kit-search-results">
      <p role="status">{options.length ? `${options.length} matching ${options.length===1?"item":"items"}` : "No matching items."}</p>
      {options.length>0&&<ul aria-label="Matching kit items">{options.map(item=><li key={item.id}>
       <button type="button" disabled={navigationLocked} onClick={()=>go(item)}>
        <strong>{item.description}</strong><small>{String(item.attributes?.item_id||item.source_code)} · {item.location||"Unassigned bag"}</small>
       </button>
      </li>)}</ul>}
     </div>}
    </div>
    {!searching&&<label>Jump to item<select aria-label="Jump to item" value={current?.id??""} disabled={navigationLocked||!options.length}
     onChange={e=>go(order.find(item=>item.id===e.target.value))}>
     {!current&&<option value="" disabled>No kit items</option>}
     {options.map(item=><option key={item.id} value={item.id}>
      {isComplete(item)?"Complete":"Open"} · {String(item.attributes?.item_id||item.source_code)} · {item.description} · {item.location}
     </option>)}
    </select></label>}
   </div>
   {canBulkEdit&&<details className="bulk-item-list">
    <summary>Select multiple items ({selectedItems.length} selected)</summary>
    <div className="bulk-line-actions">
     <button className="secondary" disabled={navigationLocked||!options.length} onClick={()=>bulk.setIds(ids=>[...new Set([...ids,...options.map(item=>item.id)])])}>Select all matching items</button>
     <button className="secondary" disabled={navigationLocked||!selectedItems.length} onClick={bulk.clear}>Clear selection</button>
     <button className="secondary" disabled={navigationLocked||!selectedItems.some(item=>item.assessment_state==="unreviewed")} onClick={()=>void changeSelectedItems(false)}>Mark selected reviewed</button>
     <button className="secondary" disabled={navigationLocked||!selectedItems.some(item=>item.assessment_state!=="not_applicable")} onClick={()=>void changeSelectedItems(true)}>Mark selected not applicable</button>
     <span role="status">{bulk.running?"Saving selected items…":bulk.message}</span>
    </div>
    <ul>{options.map(item=><li key={item.id}>
     <label><input type="checkbox" disabled={navigationLocked} checked={bulk.ids.includes(item.id)} onChange={()=>bulk.toggle(item.id)}/>
      <span className="item-code">{String(item.attributes?.item_id||item.source_code)}</span>
      <span>{item.description}</span>
      <small>{item.assessment_state==="not_applicable"?"Not applicable":isComplete(item)?"Reviewed":"Needs review"}</small>
     </label>
    </li>)}</ul>
   </details>}
  </div>
  {current&&<>
   {/\boxygen\b/i.test(`${current.location} ${current.description}`)&&props.openOxygenDetails&&
    <div className="template-actions">
      {current.attributes?.oxygen_pricing_action==="new_set"&&<span className="badge">New oxygen set selected</span>}
      {current.attributes?.oxygen_pricing_action==="keep_or_test"&&<span className="badge">Keep existing set or test cylinders</span>}
      <button type="button" className="secondary" disabled={navigationLocked} onClick={props.openOxygenDetails}>Edit oxygen details and charges</button>
    </div>}
   <Line key={current.id} {...props} busy={props.busy||bulk.running} item={current} onDirtyChange={setDirty} onAdvance={()=>go(bagOrder[index+1])}/>
   <div className="guided-navigation" aria-label="Item navigation">
    <button className="secondary" disabled={navigationLocked||index<=0} onClick={()=>go(bagOrder[index-1])}>Previous</button>
    <span>Item {index+1} of {bagOrder.length}</span>
    <button className="secondary" disabled={navigationLocked||!nextUnchecked} onClick={()=>go(nextUnchecked)}>Next unchecked</button>
    <button className="primary" disabled={navigationLocked||index>=bagOrder.length-1} onClick={()=>go(bagOrder[index+1])}>Next</button>
   </div>
   {dirty&&<p className="guided-save-hint" role="status">Wait for autosave or save the current item before moving on.</p>}
  </>}
  {props.phase==="supply"&&props.check.status==="packing"&&
   <button className="primary" disabled={navigationLocked||complete!==order.length} onClick={()=>props.command("finish",{check_id:props.check.id})}>Finish medical packing</button>}
 </section>;
}
