"use client";
import { DraftActions, useDraftHistory } from "./draft-history";
import DraftForm from "./draft-form";
import { useState } from "react";
import { calculateFinance } from "@/lib/finance";
import { euros, quantities } from "@/lib/rules";
import { checkItemsInWorkbookOrder } from "@/lib/workbook-order";
import type { CheckItem } from "@/lib/types";
import type { CheckPanelProps } from "./check-setup";

export function FinanceBreakdown({snapshot}:{snapshot:Record<string,unknown>}){
 const lines=Array.isArray(snapshot.lines)?snapshot.lines as Record<string,unknown>[]:[];
 return <><div className="table-wrap"><table><thead><tr><th>Description</th><th>Quantity</th><th>Net</th><th>VAT %</th><th>VAT</th><th>Total</th></tr></thead><tbody>{lines.map((line,n)=><tr key={n}><td><strong>{String(line.description??"")}</strong></td><td>{Number(line.quantity??1)}</td><td>{euros(Number(line.net??Number(line.quantity)*Number(line.unit_price)))}</td><td>{String(line.vat_percent??"—")}</td><td>{line.vat==null?"—":euros(Number(line.vat))}</td><td>{line.total==null?"—":euros(Number(line.total))}</td></tr>)}</tbody></table></div><div className="finance-totals"><span>Net <b>{euros(Number(snapshot.subtotal??0))}</b></span><span>VAT <b>{snapshot.vat==null?"Not recorded":euros(Number(snapshot.vat))}</b></span><span>Total <b>{snapshot.total==null?"Net only":euros(Number(snapshot.total))}</b></span></div></>;
}
type CostAnalysisProps = CheckPanelProps & {
  edit: (item: CheckItem) => void;
  openTab: (tab: "Setup" | "Assessment" | "Quote") => void;
};

export function CostAnalysis({data, check, busy, command, edit, openTab}: CostAnalysisProps) {
  const quote = calculateFinance(data,check,"quote");
  const assessing = check.status === "assessing";
  const items = checkItemsInWorkbookOrder(data,check.id);
  const unresolved = items.filter(item => item.assessment_state === "unreviewed" ||
    item.attributes?.requirement_unknown || item.attributes?.price_missing).length;
  const pricingReviewed = (check.attributes?.workflow as {finance?: {pricing_reviewed?: boolean}} | undefined)?.finance?.pricing_reviewed === true;
  const setupPending = quote.pricing_missing || !quote.tax_reviewed || !pricingReviewed;
  const importPending = check.attributes?.review_required === true;
  const ready = !setupPending && !unresolved && !importPending;
  const activeQuote = data.quotes.find(row => row.check_id === check.id && !row.superseded_at);
  const proposal = activeQuote?.financials?.total ?? activeQuote?.subtotal ?? quote.total;
  const proposalLabel = activeQuote ? "Saved quote total" : "Estimated total incl. VAT";

  return <section className="panel workflow-panel cost-analysis">
    <div className="section-heading">
      <div><h2>Cost analysis</h2><p>Review the estimate before preparing the quote.</p></div>
      {assessing ? <button className="primary" disabled={busy || !ready}
        onClick={() => void command("prepare_quote",{check_id:check.id})}>Prepare quote snapshot</button>
        : activeQuote && <button className="secondary" onClick={() => openTab("Quote")}>View saved quote</button>}
    </div>

    <div className="finance-summary cost-overview">
      <div><span>Assessment fee</span><strong>{euros(quote.assessment_fee)}</strong></div>
      <div><span>Planned kit replacements</span><strong>{euros(quote.items_subtotal)}</strong></div>
      <div><span>{proposalLabel}</span><strong>{euros(Number(proposal))}</strong>
        {assessing && !ready && <small>Updates as you finish the checklist</small>}
      </div>
    </div>

    {assessing && <section className="quote-readiness" aria-labelledby="quote-readiness-title">
      <h3 id="quote-readiness-title">{ready ? "Ready to prepare the quote" : "Before you prepare the quote"}</h3>
      {!ready && <ul>
        {(!!unresolved || importPending) && <li>
          <div><strong>Finish arrival review</strong><p>{unresolved ? `${unresolved} kit lines need review.` : "The imported check needs review."}</p></div>
          <button className="secondary" onClick={() => openTab("Assessment")}>Open Arrival check</button>
        </li>}
        {setupPending && <li>
          <div><strong>Confirm pricing and VAT</strong><p>Review the fee, your pricing choices, and tax treatment.</p></div>
          <button className="secondary" onClick={() => openTab("Setup")}>Open Setup</button>
        </li>}
      </ul>}
      {!!quote.warnings.length && <details>
        <summary>Pricing and VAT notes</summary>
        <ul className="cost-notes">{quote.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
      </details>}
    </section>}

    <details className="cost-details">
      <summary>Quote cost breakdown</summary>
      <FinanceBreakdown snapshot={activeQuote?.financials && Object.keys(activeQuote.financials).length
        ? activeQuote.financials : activeQuote ? {subtotal:activeQuote.subtotal,lines:activeQuote.lines} : {...quote}} />
    </details>
    <details className="cost-details">
      <summary>Kit item prices and quantities ({items.length})</summary>
      <div className="table-wrap"><table>
        <thead><tr><th>Item / bag</th><th>Packs to add</th><th>Sell / pack</th><th>Planned value</th><th>Invoice basis</th><th>Override</th></tr></thead>
        <tbody>{items.map(item => {
          const q = quantities(item,data.batches);
          const packPrice = item.attributes?.oxygen_pricing_action === "new_set" ? 775 : item.unit_price;
          return <tr key={item.id}>
            <td><strong>{item.description}</strong><small>{String(item.attributes?.item_id ?? item.source_code)} · {item.location}</small></td>
            <td>{q.needed}</td><td>{euros(packPrice)}</td><td>{euros(q.needed * packPrice)}</td>
            <td>{q.outstanding === 0 && item.assessment_state !== "unreviewed" ? euros(q.needed * packPrice) : "Not complete"}</td>
            <td>{assessing ? <button className="secondary" onClick={() => edit(item)}>Quantity / price</button> : "Revise quote first"}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </details>
  </section>;
}
export function QuotePanel({data,check,busy,command}:CheckPanelProps){
 const quotes=data.quotes.filter(q=>q.check_id===check.id),active=quotes.filter(q=>!q.superseded_at);
 return <section className="panel workflow-panel"><div className="section-heading"><div><h2>Quote snapshots</h2><p>Preparing freezes the breakdown. Client approval is recorded separately. Earlier revisions remain in history.</p></div></div>{active.length===0&&<p className="info">Save the setup, finish arrival assessments, then prepare the quote from Cost analysis.</p>}{active.map(q=><div key={q.id}><span className={`complete-flag ${q.status==="approved"?"is-complete":"is-open"}`}>{q.status==="approved"?"APPROVED":"AWAITING APPROVAL"}</span><FinanceBreakdown snapshot={q.financials&&Object.keys(q.financials).length?q.financials:{subtotal:q.subtotal,lines:q.lines}}/>{q.status==="draft"&&<div className="workflow-actions"><button className="primary" disabled={busy||check.status!=="awaiting_approval"} onClick={()=>command("approve_quote",{check_id:check.id})}>Record client approval</button></div>}</div>)}{quotes.some(q=>q.superseded_at)&&<details><summary>Previous revisions ({quotes.filter(q=>q.superseded_at).length})</summary>{quotes.filter(q=>q.superseded_at).map(q=><div key={q.id}><p>{q.created_at} · {q.status} · superseded {q.superseded_at}</p><FinanceBreakdown snapshot={q.financials??{subtotal:q.subtotal,lines:q.lines}}/></div>)}</details>}</section>;
}
export function InvoicePanel({data,check,busy,command}:CheckPanelProps){
 const invoiceDraft=useDraftHistory(""),[copyStatus,setCopyStatus]=useState("");
 const number=invoiceDraft.value;
 const tracker=(check.attributes?.finance_tracker??{}) as Record<string,string>;
 const invoices=data.invoices?.filter(i=>i.check_id===check.id)??[];
 const preview=calculateFinance(data,check,"invoice");
 const snapshot=invoices.at(-1)?.financials??{...preview};
 const workflow=(check.attributes?.workflow??{}) as Record<string,unknown>;
 const billing=(snapshot.billing??{name:workflow.billing_name,address:workflow.billing_address,vat_number:workflow.vat_number}) as Record<string,unknown>;
 const text=[`Billing: ${String(billing.name??"")}`,String(billing.address??""),`VAT number: ${String(billing.vat_number??"")}`,`Vessel: ${data.vessels.find(v=>v.id===check.vessel_id)?.name??""}`,`Invoice reference: ${invoices.at(-1)?.invoice_number??"DRAFT"}`,...(snapshot.lines as Record<string,unknown>[]??[]).map(line=>`${line.description}\nNet EUR ${Number(line.net).toFixed(2)} | VAT ${line.vat_percent}% EUR ${Number(line.vat).toFixed(2)} | Total EUR ${Number(line.total).toFixed(2)}`),`Net EUR ${Number(snapshot.subtotal).toFixed(2)}\nVAT EUR ${Number(snapshot.vat).toFixed(2)}\nTotal EUR ${Number(snapshot.total).toFixed(2)}`].join("\n\n");
 return <section className="panel workflow-panel"><div className="section-heading"><div><h2>Invoice and iPaidThat tracker</h2><p>The app prepares a snapshot and copy text. Sending and e-invoicing take place in iPaidThat; recording dates here does not send anything.</p></div></div>{!invoices.length&&<p className="info">Invoice preparation unlocks after packing is complete and a current approved quote exists. This preview excludes partial lines.</p>}<FinanceBreakdown snapshot={snapshot}/><div className="workflow-actions"><label>Invoice number<input value={number} disabled={busy||invoices.length>0} onChange={e=>invoiceDraft.edit(e.target.value)}/></label><DraftActions {...invoiceDraft} busy={busy} locked={invoices.length>0} label="Invoice number draft"
   saveLabel="Freeze invoice draft" saveDisabled={check.status!=="complete"||!number.trim()}
   onSave={async()=>{if(await command("create_invoice",{check_id:check.id,invoice_number:number}))invoiceDraft.reset(number);}} /></div>{invoices.map(i=><p key={i.id} className="info">{i.invoice_number} · {i.status} · {i.created_at}</p>)}
 <details><summary>iPaidThat copy text</summary><pre className="copy-text">{text}</pre><button className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(text);setCopyStatus("Copied.");}catch{setCopyStatus("Select the text above and copy it manually.");}}}>Copy invoice lines</button><span role="status">{copyStatus}</span></details>
 <DraftForm busy={busy} key={JSON.stringify(tracker)} onSubmit={async e=>{e.preventDefault();const form=new FormData(e.currentTarget);await command("save_finance_tracker",{check_id:check.id,tracker:Object.fromEntries(["quote_sent_at","invoice_sent_at","invoice_paid_at","ipaid_external_id","ipaid_url","notes"].map(k=>[k,String(form.get(k)??"")]))});}}><h3 className="workflow-subheading">Progress tracker</h3><div className="workflow-form-grid">{[["quote_sent_at","Quote sent","date"],["invoice_sent_at","Invoice sent","date"],["invoice_paid_at","Invoice paid","date"],["ipaid_external_id","iPaidThat invoice ID","text"],["ipaid_url","iPaidThat record URL","url"],["notes","Finance notes","text"]].map(([key,label,type])=><label key={key}>{label}<input name={key} type={type} defaultValue={tracker[key]??""}/></label>)}</div><button className="primary" disabled={busy}>Save tracker</button></DraftForm>
 </section>;
}
