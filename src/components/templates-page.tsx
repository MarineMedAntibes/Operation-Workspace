"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Template, TemplateItem, Workspace } from "@/lib/types";
import type { Action } from "@/lib/commands";
import { matchesKitLine, requiredPacks } from "@/lib/rules";
import { editableCrewBands, isTemplateLineReviewed, reviewedCatalogueItemKey, templateCrewQuantity, templateLineIssues, templateMaximumPacks, templatePriceKey, templateRequiredPacks } from "@/lib/template-review";
import { catalogueCodeKey, catalogueItemId } from "@/lib/catalogue";
import { bagColour } from "@/lib/bag-colour";
import DraftForm from "./draft-form";
import { useBulkLineSelection } from "./bulk-line-selection";
import { inWorkbookOrder, workbookPosition } from "@/lib/workbook-order";

const packPrice = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 4 });
const bagPalette = [
  ["Red", "#ff0000"], ["Dark red", "#910000"], ["Blue", "#538dd5"], ["Navy", "#17365d"],
  ["Green", "#00b050"], ["Teal", "#599394"], ["Purple", "#4633b5"], ["Yellow", "#ffdd00"], ["Orange", "#d4791e"],
] as const;

function templateLabel(template: Template) {
  const importedDraft = !template.published && !template.ever_published && /^handover-v\d+[a-z]?-[0-9a-f]{8}$/i.test(template.version);
  return importedDraft ? template.name : `${template.name} · ${template.version}`;
}

type Props = { data: Workspace; demo?: boolean; busy: boolean; dirty: boolean; onDirtyChange: (dirty: boolean) => void; serverError?: string; command: (action: Action, payload: Record<string, unknown>) => Promise<boolean | undefined> };
export default function TemplatesPage({ data, demo, busy: commandBusy, dirty, onDirtyChange, serverError, command }: Props) {
  const bulk = useBulkLineSelection();
  const busy = commandBusy || bulk.running;
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [showRetired, setShowRetired] = useState(false);
  const [nextReviewId, setNextReviewId] = useState<string>();
  const [collapsedBags, setCollapsedBags] = useState(new Set<string>());
  const [needsReview, setNeedsReview] = useState(false);
  const [lastSaved, setLastSaved] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const [editError, setEditError] = useState("");
  const [manage, setManage] = useState<"rename" | "lock" | "unlock" | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TemplateItem | "new" | null>(null);
  const editHeading = useRef<HTMLHeadingElement>(null);
  const editDialog = useRef<HTMLDialogElement>(null);
  const [supplierChoice,setSupplierChoice] = useState<string>();
  const [preview, setPreview] = useState<{ line: TemplateItem | "new"; quantity: string; scaling: TemplateItem["scaling"]; itemId: string; linkedItemId: string; pack: string; maximum: string; colourMode: string; customColour: string; location: string }>();
  const [pendingDraft, setPendingDraft] = useState<{ framework: string; category: string; version: string } | null>(null);
  useEffect(() => {
    setPreview(undefined);
    setSupplierChoice(undefined);
    if (editing && editDialog.current) {
      if (!editDialog.current.open) editDialog.current.showModal();
      editHeading.current?.focus();
    }
  }, [editing]);
  useEffect(() => {
    if (!pendingDraft) return;
    const created = data.kit_templates.find((t) => t.framework === pendingDraft.framework && t.category === pendingDraft.category && t.version === pendingDraft.version);
    if (created) { setCollapsedBags(new Set()); setSelected(created.id); setPendingDraft(null); }
  }, [data.kit_templates, pendingDraft]);
  useEffect(() => {
    if (nextReviewId) {
      setEditing(data.template_items.find(line => line.id === nextReviewId) ?? null);
      setNextReviewId(undefined);
    }
  }, [data.template_items, nextReviewId]);
  const template = data.kit_templates.find((t) => t.id === selected);
  const frozen = !!template && (template.published || template.ever_published || data.kit_checks.some(c => c.template_id === template.id));
  const locked = frozen || template?.edit_locked === true;
  const managementReady = demo || template?.edit_locked !== undefined;
  const lines = inWorkbookOrder(data.template_items.filter((i) => i.template_id === selected));
  const groups = new Map<string, { line: TemplateItem; position: number }[]>();
  for (const [index, line] of lines.entries()) {
    if (!matchesKitLine(search,line.description,line.attributes.item_id,line.source_code,line.location,line.pack_description) || (needsReview && isTemplateLineReviewed(line))) continue;
    const group = groups.get(line.location) ?? [];
    group.push({ line, position: index + 1 });
    groups.set(line.location, group);
  }
  function toggleBag(bag: string) {
    setCollapsedBags(previous => {
      const next = new Set(previous);
      if (!next.delete(bag)) next.add(bag);
      return next;
    });
  }
  const remaining = lines.filter(line => !isTemplateLineReviewed(line));
  const matchingIds = [...groups.values()].flat().map(({ line }) => line.id);
  const selectedLines = lines.filter(line => bulk.ids.includes(line.id));
  useEffect(() => { bulk.clear(); }, [selected]);
  async function changeSelectedLines(remove: boolean) {
    if (!template || locked || busy || dirty || !selectedLines.length) return;
    const pending = remove ? selectedLines : selectedLines.filter(line => !isTemplateLineReviewed(line) && !templateLineIssues(line).length);
    if (!pending.length) return;
    if (!window.confirm(remove
      ? `Delete ${pending.length} selected lines from this draft?`
      : `Confirm the sell price, pack breakdown and crew quantities for ${pending.length} selected lines?`)) return;
    setEditing(null);
    await bulk.apply(pending, async rows => await command(remove ? "delete_template_lines" : "review_template_lines", {
      template_id: template.id,
      lines: rows.map(line => ({ id: line.id, revision: line.edit_revision })),
    }) ? rows.map(line => line.id) : []);
  }
  function publishDraft() {
    if (!template || !canLeave()) return;
    const replacement = "This version will be frozen and replace the currently published version for this kit family.";
    if (remaining.length) {
      if (window.confirm(`Publish with ${remaining.length} ${remaining.length === 1 ? "line" : "lines"} still needing review? Prices or quantities may be incomplete or inaccurate. ${replacement}`)) {
        void command("publish_unreviewed_template", { template_id: template.id, confirm_unreviewed: true });
      }
    } else if (window.confirm(`Publish this version? ${replacement}`)) {
      void command("publish_template", { template_id: template.id });
    }
  }
  const baseline = editing === "new" ? "1" : editing?.attributes.requirement_unknown ? "" : String(editing?.baseline_packs ?? "");
  const currentPreview = preview && preview.line === editing ? preview : { quantity: baseline, maximum: editing && editing !== "new" ? String(templateMaximumPacks(editing.attributes) ?? "") : "", scaling: editing && editing !== "new" ? editing.scaling : "fixed" as const };
  const sharedPricingReady = demo || data.template_sell_prices !== undefined;
  const editedLine = editing && editing !== "new" ? editing : undefined;
  const originalColour = String(editedLine?.attributes.bag_colour ?? "").toLowerCase();
  const originalColourMode = !/^#[0-9a-f]{6}$/.test(originalColour) ? "" : bagPalette.some(([, colour]) => colour === originalColour) ? originalColour : "custom";
  const colourPreview = preview?.line === editing ? preview : undefined;
  const colourMode = colourPreview?.colourMode ?? originalColourMode;
  const automaticColour = bagColour({ location: colourPreview?.location ?? editedLine?.location ?? "" });
  const customColour = colourPreview?.customColour || originalColour || automaticColour;
  const visibleColour = colourMode === "custom" ? customColour : colourMode || automaticColour;
  const supplierProducts = editing ? data.vendor_products.filter(product => product.vendor_id) : [];
  const catalogueById = new Map(data.vendor_products.map(product => [product.id,product]));
  const vendorNames = new Map(data.vendors.map(vendor => [vendor.id,vendor.name]));
  const supplierCodes = [editedLine?.attributes.item_id,editedLine?.attributes.reg_code].filter((code):code is string => typeof code === "string" && !!code.trim()).map(catalogueCodeKey);
  const preferredProducts = new Set(data.catalogue_product_codes?.filter(link => link.role === "preferred" &&
    (template?.framework === "ALL" || link.framework === template?.framework) && supplierCodes.includes(link.code_key)).map(link => link.product_id));
  const importedMatches = new Set(supplierProducts.filter(product => String(product.attributes?.matched_item_ids ?? "")
    .split(/[;,|\n]+/).some(code => supplierCodes.includes(catalogueCodeKey(code)))).map(product => product.id));
  const linkedProductId = String(editedLine?.attributes.primary_catalogue_product_id ?? "");
  const savedSupplierId = String(editedLine?.attributes.primary_supplier_id ?? catalogueById.get(linkedProductId)?.vendor_id ?? "");
  const supplierId = supplierChoice ?? savedSupplierId;
  const importedSupplierNotes = [...new Set(supplierProducts.filter(product => importedMatches.has(product.id))
    .map(product => String(product.attributes?.preferred_supplier ?? "").trim()).filter(Boolean))];
  const importedSupplierNames = new Set(importedSupplierNotes.map(note => catalogueCodeKey(note.replace(/\s+20\d{2}$/,""))));
  const itemKey = templatePriceKey(preview?.line === editing ? preview?.itemId : editedLine?.attributes.item_id);
  const packKey = templatePriceKey(preview?.line === editing ? preview?.pack : editedLine?.pack_description);
  const linkedKitKey = reviewedCatalogueItemKey(preview?.line === editing ? preview?.linkedItemId || preview?.itemId : editedLine?.attributes.linked_kit_item_id || editedLine?.attributes.item_id);
  const sharedPrice = data.template_sell_prices?.find(price => price.item_key === linkedKitKey && price.pack_key === packKey) ??
    data.template_sell_prices?.find(price => price.item_key === itemKey && price.pack_key === packKey);
  const matchingDraftLines = itemKey && packKey ? data.template_items.filter(line =>
    line.id !== editedLine?.id && reviewedCatalogueItemKey(line.attributes.linked_kit_item_id||line.attributes.item_id)===linkedKitKey && templatePriceKey(line.pack_description) === packKey &&
    line.attributes.local_price_override!==true &&
    data.kit_templates.some(t => t.id === line.template_id && !t.published && !t.ever_published) &&
    !data.kit_checks.some(check => check.template_id === line.template_id)).length : 0;
  const health = [
    ...(!lines.length ? ["This template has no lines."] : []),
    ...(lines.some(i=>i.attributes.price_missing) ? ["Review missing sell prices before publication."] : []),
    ...(lines.some(i=>i.scaling === "fixed" && !Number.isInteger(Number(i.baseline_packs))) ? ["Some baseline quantities are fractional packs; review pack sizes and whole-pack entry."] : []),
    ...(lines.some(i=>!i.attributes.item_id) ? ["Some lines have no separate original Item ID; check their source references before Excel export."] : []),
    ...(template?.framework==="ALL"&&lines.some(i=>!i.attributes.statutory_section) ? ["Review mandatory-versus-extra classification for every combined-regulation line."] : []),
  ];
  const canLeave = () => !busy && (!dirty || window.confirm("Discard unsaved template changes?"));
  function openLine(line: TemplateItem | "new" | null) {
    if (!canLeave()) return;
    setEditError("");
    setSaveFailed(false);
    setCreating(false);
    setManage(null);
    setEditing(line);
  }
  function openManagement(action: "rename" | "lock" | "unlock") {
    if (!canLeave()) return;
    setCreating(false);
    setEditing(null);
    setEditError("");
    setManage(action);
  }
  async function saveManagement(element: HTMLFormElement) {
    if (!template || !manage) return;
    setEditError("");
    const form = new FormData(element);
    const password = String(form.get("password") ?? "");
    if (manage === "lock" && password !== form.get("confirm_password")) {
      setEditError("The passphrases do not match.");
      return;
    }
    const action = manage === "rename" ? "rename_template" : manage === "lock" ? "lock_template" : "unlock_template";
    const payload = { template_id: template.id, ...(manage === "rename" ? { name: form.get("name") } : { password }) };
    if (manage !== "rename") element.reset();
    if (await command(action, payload)) setManage(null);
  }
  async function create(form: FormData) {
    const payload = Object.fromEntries(form.entries());
    if (!payload.source_template_id) delete payload.source_template_id;
    if (await command("create_template", payload)) {
      setPendingDraft({ framework: String(payload.framework), category: String(payload.category), version: String(payload.version).trim() });
      setCreating(false);
    }
  }
  async function save(form: FormData, advance: boolean) {
    setEditError("");
    setSaveFailed(false);
    if (!template || !editing) return;
    const original = editing === "new" ? undefined : editing;
    const attrs = { ...original?.attributes };
    const linkedId = String(form.get("linked_kit_item_id")??"").trim();
    if (linkedId) attrs.linked_kit_item_id = linkedId;
    else delete attrs.linked_kit_item_id;
    if (!original) attrs.sort_order = lines.length ? Math.max(...lines.map((line, index) => (workbookPosition(line.attributes) ?? index + 3) - 3)) + 1 : 0;
    const price = String(form.get("unit_price") ?? "").trim();
    const quantity = String(form.get("baseline_packs") ?? "").trim();
    const scaling = String(form.get("scaling"));
    const maximum = scaling === "band" ? String(form.get("maximum_packs") ?? "").trim() : "";
    const crewPacks: Record<string,number> = {};
    for (const band of editableCrewBands) {
      const value = String(form.get(`crew_packs_${band}`) ?? "").trim();
      if (value === "") continue;
      const packs = Number(value);
      if (!Number.isInteger(packs) || packs < 0 || packs > 1000000) {
        setEditError(`Enter a whole-pack quantity for ${band} crew.`);
        return;
      }
      crewPacks[band] = packs;
    }
    delete attrs.crew_packs;
    if (Object.keys(crewPacks).length) attrs.crew_packs = crewPacks;
    delete attrs.primary_catalogue_product_id;
    delete attrs.primary_supplier_id;
    const supplier = String(form.get("primary_supplier_id") ?? "");
    const supplierProduct = String(form.get("primary_catalogue_product_id") ?? "");
    if (supplierProduct && catalogueById.get(supplierProduct)?.vendor_id !== supplier &&
      !(supplier === savedSupplierId && supplierProduct === linkedProductId && !catalogueById.has(supplierProduct))) {
      setEditError("Choose a catalogue product from the selected supplier, or leave the product blank.");
      return;
    }
    if (supplier) attrs.primary_supplier_id = supplier;
    if (supplierProduct) attrs.primary_catalogue_product_id = supplierProduct;
    delete attrs.maximum_packs;
    if (maximum !== "") {
      const cap = Number(maximum);
      if (!quantity || !Number.isInteger(cap) || cap < Math.round(Number(quantity)) || cap > 1000000) {
        setEditError("Enter a whole-pack maximum at least as large as the 10-crew quantity.");
        return;
      }
      attrs.maximum_packs = cap;
    }
    attrs.price_missing = price === "";
    attrs.requirement_unknown = quantity === "";
    attrs.price_quantity_reviewed = form.has("price_quantity_reviewed");
    if (attrs.price_quantity_reviewed && (!price || !quantity || (scaling === "fixed" && !Number.isInteger(Number(quantity))))) {
      setEditError("Enter a sell price and a valid quantity before confirming. Fixed quantities must be whole packs.");
      return;
    }
    for (const key of ["item_id", "dose_route", "uses", "side_effects", "statutory_section", "notes"]) attrs[key] = String(form.get(key) ?? "");
    for (const key of ["ned", "refrigerated", "masters_safe", "flammable"]) attrs[key] = form.has(key);
    if (form.has("oxygen_set")) attrs.oxygen_set = true;
    else delete attrs.oxygen_set;
    const location = String(form.get("location") ?? "").trim();
    if (original && location !== original.location && !attrs.workbook_layout_key) {
      attrs.workbook_layout_key = String(original.attributes.line_key ||
        `${original.attributes.item_id || original.source_code.split("|")[0]}|${original.location}`);
    }
    const colourMode = String(form.get("bag_colour_mode") ?? "");
    const colour = colourMode === "custom" ? String(form.get("bag_colour_custom") ?? "") : colourMode;
    if (/^#[0-9a-f]{6}$/i.test(colour)) attrs.bag_colour = colour;
    else delete attrs.bag_colour;
    const index = original ? lines.findIndex(line => line.id === original.id) : -1;
    const position = index >= 0 ? Number(form.get("line_position")) - 1 : -1;
    if (index >= 0 && (!Number.isInteger(position) || position < 0 || position >= lines.length)) {
      setEditError("Choose a valid position in this template.");
      return;
    }
    let reordered: TemplateItem[] | undefined;
    if (original && index >= 0 && position !== index) {
      reordered = [...lines];
      reordered.splice(index, 1);
      reordered.splice(position, 0, original);
    }
    const payload = { ...(reordered ? { line_order: reordered.map(line => ({ id: line.id, revision: line.edit_revision })) } : {}),
      price_scope: form.get("price_scope")==="official" ? "official" : "line", template_id: template.id, ...(original ? { item_id: original.id, expected_revision: original.edit_revision } : {}), source_code: String(form.get("source_code")), description: String(form.get("description")), location, pack_description: String(form.get("pack_description")), baseline_packs: Number(quantity), scaling, unit_price: Number(price), attributes: attrs };
    if (await command("save_template_item", payload)) {
      const reviewOrder = reordered ?? lines;
      const reviewIndex = reordered ? position : index;
      const next = [...reviewOrder.slice(reviewIndex + 1), ...reviewOrder.slice(0, Math.max(0, reviewIndex))]
        .find(line => !isTemplateLineReviewed(line));
      setLastSaved(String(payload.description));
      setEditing(null);
      if (advance && next) setNextReviewId(next.id);
    } else setSaveFailed(true);
  }
  const field = (name: string, label: string, value: unknown, type = "text", required = false) => <label key={name}>{label}<input name={name} type={type} defaultValue={String(value ?? "")} required={required} min={type === "number" ? 0 : undefined} step={type === "number" ? "any" : undefined} /></label>;
  return <>
    <section className="panel template-panel">
      <div className="toolbar template-selection"><label>Template version<select aria-label="Template version" value={selected} onChange={(e) => { if (!canLeave()) return; setSelected(e.target.value); setCollapsedBags(new Set()); setManage(null); setEditing(null); setEditError(""); setSearch(""); setLastSaved(""); }}>{<option value="">Choose a template…</option>}{data.kit_templates.filter(t => showRetired || t.published || !t.ever_published || t.id === selected).sort((a, b) => a.name.localeCompare(b.name) || b.version.localeCompare(a.version)).map((t) => <option key={t.id} value={t.id}>{templateLabel(t)} · {t.published ? "Published" : t.ever_published ? "Retired" : t.edit_locked ? "Locked draft" : "Draft"}</option>)}</select></label><label className="checkbox-label"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} />Show retired versions</label><button className="primary" disabled={busy} onClick={() => { if (!canLeave()) return; setCreating(!creating); setManage(null); setEditing(null); }}>New template / version</button></div>
      {creating && <DraftForm busy={busy} className="template-form" onDirtyChange={onDirtyChange} onSubmit={(e) => { e.preventDefault(); void create(new FormData(e.currentTarget)); }}>
        <h2>Create a draft</h2><label>Copy lines from<select name="source_template_id" defaultValue={template?.id ?? ""} onChange={(e) => { const source = data.kit_templates.find((t) => t.id === e.target.value); if (source) for (const key of ["name", "framework", "category"] as const) { const field = e.currentTarget.form?.elements.namedItem(key) as HTMLInputElement | HTMLSelectElement | null; if (field) field.value = source[key]; } }}><option value="">Start with an empty list</option>{data.kit_templates.map((t) => <option key={t.id} value={t.id}>{templateLabel(t)}</option>)}</select></label>
        {field("name", "Template name", template?.name, "text", true)}
        <label>Framework<select name="framework" defaultValue={template?.framework ?? "MSN"}>{["MSN", "Malta", "ALL"].map((s) => <option key={s}>{s}</option>)}</select></label>
        <label>Category<select name="category" defaultValue={template?.category ?? "CAT A"}>{["CAT A", "CAT B", "CAT C PLUS"].map((s) => <option key={s}>{s}</option>)}</select></label>
        {field("version", "New version identifier (must be unique in this kit family)", "", "text", true)}
        <button className="primary" disabled={busy}>Create draft</button><button type="button" className="secondary" onClick={() => { if (canLeave()) setCreating(false); }}>Cancel</button>
      </DraftForm>}
      {template && <>
        <div className="section-heading template-heading"><div><h2>{templateLabel(template)}</h2><p>{lines.length} lines · {template.framework} / {template.category} · {template.published ? "Published" : frozen ? "Retired / frozen" : locked ? "Locked draft" : "Editable draft"}</p></div><div className="template-actions">{!frozen && managementReady && !locked && <button className="secondary" disabled={busy} onClick={() => openManagement("rename")}>Rename draft</button>}{!demo && managementReady && !frozen && <button className="secondary" disabled={busy} onClick={() => openManagement(locked ? "unlock" : "lock")}>{locked ? "Unlock draft" : "Lock draft"}</button>}{!locked && <><button className="secondary" disabled={busy} onClick={() => openLine("new")}>Add line</button>{sharedPricingReady && <button className="secondary" disabled={busy} onClick={async () => {
          if (canLeave() && window.confirm(`Delete draft ${templateLabel(template)} and all its lines?`) &&
            await command("delete_template", { template_id: template.id })) {
            setSelected(""); setEditing(null);
          }
        }}>Delete draft</button>}<button className="primary" disabled={busy || !lines.length} onClick={publishDraft}>Publish version</button></>}{frozen && <button className="primary" disabled={busy} onClick={() => { setEditing(null); setManage(null); setCreating(true); }}>Clone for review</button>}{template.published && <button className="secondary" disabled={busy} onClick={() => { if (window.confirm("Retire this version from new checks? Existing checks are preserved.")) void command("retire_template", { template_id: template.id }).then(ok => { if (ok) { setSelected(""); setEditing(null); } }); }}>Retire version</button>}</div></div>
        {manage && <form key={manage} className="template-form" onSubmit={event => {
          event.preventDefault();
          void saveManagement(event.currentTarget);
        }}>
          <h2>{manage === "rename" ? "Rename draft" : manage === "lock" ? "Lock this draft" : "Unlock this draft"}</h2>
          {manage === "rename" ? field("name", "Template name", template.name, "text", true) : <>
            <label>Template passphrase<input name="password" type="password" autoComplete={manage === "lock" ? "new-password" : "off"} required minLength={12} maxLength={72} /></label>
            {manage === "lock" && <label>Confirm passphrase<input name="confirm_password" type="password" autoComplete="new-password" required minLength={12} maxLength={72} /></label>}
            <p>{manage === "lock" ? "Use at least 12 characters. Staff can still view the draft, but will need the passphrase to unlock editing." : "Unlocking reopens editing for all staff."}</p>
          </>}
          {editError && <div role="alert" className="error">{editError}</div>}
          <div className="template-actions"><button className="primary" disabled={busy}>{manage === "rename" ? "Save name" : manage === "lock" ? "Lock draft" : "Unlock draft"}</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setManage(null)}>Cancel</button></div>
        </form>}
        <div className="template-review-summary">
          <div>
            <strong>{frozen ? "Version history" : locked ? "Editing locked" : `${lines.length - remaining.length} of ${lines.length} lines reviewed`}</strong>
            {!locked && <progress aria-label="Template review progress" value={lines.length - remaining.length} max={lines.length || 1} />}
            <p>{frozen ? "Create a draft to edit this version for future checks." : locked ? "Unlock this draft to resume editing." : "Edit and save each line as you go. Review remaining lines or confirm the warning to publish early."}</p>
          </div>
          {!locked && <button className="primary" disabled={busy || !remaining.length} onClick={() => openLine(remaining[0])}>Review next line</button>}
        </div>
        <details className="template-provenance"><summary>Health and source{health.length ? ` - ${health.length} to review` : ""}</summary>
          <p>Version ID {template.version}</p>
          {health.map(message => <p key={message}>{message}</p>)}
          {typeof lines[0]?.attributes.source_filename === "string" && <p>{lines[0].attributes.source_filename}</p>}
          {typeof lines[0]?.attributes.regulation_basis === "string" && <p>{lines[0].attributes.regulation_basis}</p>}
        </details>
        {lastSaved && <p className="template-save-status" role="status">Saved {lastSaved}</p>}
        {editing && <dialog ref={editDialog} className="template-line-dialog" aria-labelledby="template-line-editor-title" onCancel={event => {
          event.preventDefault(); openLine(null);
        }}>
        <div className="template-editor-heading">
          <div>
            <h2 id="template-line-editor-title" ref={editHeading} tabIndex={-1}>{editing === "new" ? "Add a template line" : editing.description}</h2>
            <p>{templateLabel(template)}{editedLine && <> · <span className="item-code">{String(editedLine.attributes.item_id || editedLine.source_code)}</span> · {editedLine.location || "Unassigned bag"}</>}</p>
          </div>
          <button type="button" className="secondary" disabled={busy} onClick={() => openLine(null)}>Close editor</button>
        </div>
        <DraftForm busy={busy} key={editing === "new" ? "new" : editing.id} className="template-form" onDirtyChange={onDirtyChange} onDraftChange={element => {
          const form = new FormData(element);
          setSupplierChoice(String(form.get("primary_supplier_id") ?? ""));
          const maximum = element.elements.namedItem("maximum_packs") as HTMLInputElement | null;
          setPreview({ line: editing, quantity: String(form.get("baseline_packs") ?? ""), scaling: form.get("scaling") === "band" ? "band" : "fixed", itemId: String(form.get("item_id") ?? ""), linkedItemId: String(form.get("linked_kit_item_id") ?? ""), pack: String(form.get("pack_description") ?? ""), maximum: maximum?.value ?? "",
            colourMode: String(form.get("bag_colour_mode") ?? ""), customColour: String(form.get("bag_colour_custom") ?? ""), location: String(form.get("location") ?? "").trim() });
        }} onSubmit={(e) => { e.preventDefault(); void save(new FormData(e.currentTarget), (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "next"); }}>
          <fieldset className="template-edit-section"><legend>Line information</legend>
          {field("source_code", "Unique line key (Item ID | bag)", editing === "new" ? "" : editing.source_code, "text", true)}
          {field("item_id", "Original Item ID", editing === "new" ? "" : editing.attributes.item_id)}
          {field("description", "Description / medicine and dose", editing === "new" ? "" : editing.description, "text", true)}
          {field("location", "Bag / location", editing === "new" ? "" : editing.location)}
          {editing !== "new" && <label>Line position<input name="line_position" type="number" min={1} max={lines.length} step={1}
            required defaultValue={lines.findIndex(line => line.id === editing.id) + 1} /></label>}
          <div className="template-bag-colour">
            <label>Bag colour
              <span className="template-colour-control">
                <span className="bag-colour-swatch" aria-hidden="true" style={{backgroundColor:visibleColour}} />
                <select name="bag_colour_mode" aria-label="Bag colour" defaultValue={originalColourMode}>
                  <option value="">Use bag default</option>
                  {bagPalette.map(([label,value])=><option key={value} value={value}>{label}</option>)}
                  <option value="custom">Custom colour</option>
                </select>
              </span>
            </label>
            <div hidden={colourMode !== "custom"}>
              <label>Custom colour<input name="bag_colour_custom" type="color" defaultValue={originalColourMode ? originalColour : automaticColour} /></label>
            </div>
          </div>
          {field("pack_description", "Pack size / breakdown", editing === "new" ? "" : editing.pack_description)}
          </fieldset><fieldset className="template-edit-section"><legend>Pricing and primary supplier</legend>
          {field("unit_price", "MMA sell price per pack (€) — enter a reviewed price", editing === "new" ? "" : editing.attributes.price_missing ? "" : editing.unit_price, "number")}
          {sharedPricingReady && <div>
            <label>Apply price to<select name="price_scope" defaultValue="line">
              <option value="line">This line only</option>
              <option value="official" disabled={!linkedKitKey||!packKey}>Official price for linked kit lines</option>
            </select></label>
            <small>{sharedPrice ? `Official price ${packPrice.format(sharedPrice.unit_price)} per pack. ` : ""}{matchingDraftLines} other eligible draft lines share this item and pack.</small>
          </div>}
          <label>Link to another kit Item ID<input name="linked_kit_item_id" list="template-related-item-ids" defaultValue={String(editedLine?.attributes.linked_kit_item_id??"")} /></label>
          <datalist id="template-related-item-ids">{[...new Set(data.template_items.map(line=>String(line.attributes.item_id??"")).filter(Boolean))].map(code=>
            <option key={code} value={code}/>)}</datalist>
          {linkedKitKey&&<small>Linked kit codes: {[...new Set(data.template_items.filter(line=>
            reviewedCatalogueItemKey(line.attributes.linked_kit_item_id||line.attributes.item_id)===linkedKitKey).map(line=>String(line.attributes.item_id??"")).filter(Boolean))].join(", ")||"No other codes linked"}</small>}
          <label>Primary supplier<select name="primary_supplier_id" aria-label="Primary supplier" defaultValue={savedSupplierId} onChange={event => {
            const product = event.currentTarget.form?.elements.namedItem("primary_catalogue_product_id") as HTMLSelectElement | null;
            if (product) product.value = "";
          }}>
            <option value="">No primary supplier assigned</option>
            {savedSupplierId&&!vendorNames.has(savedSupplierId)&&<option value={savedSupplierId}>Previously linked supplier (unavailable)</option>}
            {[...data.vendors].sort((a,b)=>Number(importedSupplierNames.has(catalogueCodeKey(b.name)))-
              Number(importedSupplierNames.has(catalogueCodeKey(a.name)))||a.name.localeCompare(b.name)).map(vendor=>
              <option key={vendor.id} value={vendor.id}>{vendor.name}{importedSupplierNames.has(catalogueCodeKey(vendor.name))?" (workbook match)":""}</option>)}
          </select></label>
          <label>Matched catalogue product (optional)<select name="primary_catalogue_product_id" aria-label="Matched catalogue product" disabled={!supplierId} defaultValue={linkedProductId}>
            <option value="">{supplierId ? "No product linked" : "Choose a primary supplier first"}</option>
            {linkedProductId&&!supplierProducts.some(product=>product.id===linkedProductId)&&<option value={linkedProductId}>Previously linked catalogue product (unavailable)</option>}
            {[...supplierProducts].sort((a,b)=>Number(preferredProducts.has(b.id))-Number(preferredProducts.has(a.id))||Number(importedMatches.has(b.id))-Number(importedMatches.has(a.id))||
              (vendorNames.get(a.vendor_id??"")??"").localeCompare(vendorNames.get(b.vendor_id??"")??"")||a.description.localeCompare(b.description)).map(product=>
              <option key={product.id} value={product.id} hidden={product.vendor_id!==supplierId} disabled={product.vendor_id!==supplierId}>{preferredProducts.has(product.id)?"Preferred code match · ":importedMatches.has(product.id)?"Imported Item ID match · ":""}{product.description}{catalogueItemId(product)||product.sku?` · ${catalogueItemId(product)||product.sku}`:""}{product.pack_description?` · ${product.pack_description}`:""}</option>)}
          </select></label>
          {importedSupplierNotes.length>0&&<small>Workbook supplier notes for this Item ID: {importedSupplierNotes.join(" · ")}</small>}
          </fieldset><fieldset className="template-edit-section"><legend>Line tags and notes</legend>
          {["dose_route", "uses", "side_effects", "statutory_section", "notes"].map((key) => field(key, key.replaceAll("_", " "), editing === "new" ? "" : editing.attributes[key]))}
          {["ned", "refrigerated", "masters_safe", "flammable"].map((key) => <label className="checkbox-label" key={key}><input type="checkbox" name={key} defaultChecked={editing !== "new" && editing.attributes[key] === true} />{key === "ned" ? "No expiry date (NED)" : key.replaceAll("_", " ")}</label>)}
          <label className="checkbox-label"><input type="checkbox" name="oxygen_set" defaultChecked={editedLine?.attributes.oxygen_set === true} />Complete oxygen set</label>
          </fieldset><fieldset className="template-edit-section"><legend>Crew quantities</legend>
          {field("baseline_packs", "Baseline packs at 10 crew", baseline, "number")}
          <label>Scaling<select name="scaling" defaultValue={editing === "new" ? "fixed" : editing.scaling}><option value="fixed">Fixed — any crew band</option><option value="band">Scales — crew band / 10</option></select></label>
          <label>Maximum packs for scaled lines (optional)<input name="maximum_packs" type="number" min={0} max={1000000} step={1}
            disabled={currentPreview.scaling !== "band"}
            defaultValue={editing === "new" ? "" : templateMaximumPacks(editing.attributes) ?? ""} /></label>
          <div className="template-crew-inputs">
            {editableCrewBands.map(band=><label key={band}>{band} crew<input name={`crew_packs_${band}`} aria-label={`Packs for ${band} crew`} type="number" min={0} max={1000000} step={1}
              placeholder={currentPreview.quantity!=="" && Number(currentPreview.quantity)>=0 ? String(requiredPacks(Number(currentPreview.quantity),currentPreview.scaling,band,currentPreview.maximum?Number(currentPreview.maximum):undefined)) : ""}
              defaultValue={editedLine ? templateCrewQuantity(editedLine.attributes,band) ?? "" : ""} /></label>)}
          </div>
          <small>Blank boxes use the calculated quantity. To stop scaling after 30 crew, enter the same pack count at 30, 40, 50 and 60.</small>
          </fieldset>
          {editedLine?.attributes.source_arrival_row != null && <details className="template-line-source">
            <summary>Import source</summary>
            {typeof editedLine.attributes.source_filename === "string" && <p>{editedLine.attributes.source_filename}</p>}
            <p>Arrival workbook row {String(editedLine.attributes.source_arrival_row)}</p>
          </details>}
          <label className="checkbox-label"><input type="checkbox" name="price_quantity_reviewed" defaultChecked={!!editedLine && isTemplateLineReviewed(editedLine)} />I verified the sell price per pack, pack breakdown and crew quantities for this line.</label>
          {(editError || (saveFailed && serverError)) && <div role="alert" className="error">{editError || serverError}</div>}
          <div className="template-actions template-editor-footer"><button className="primary" disabled={busy}>Save line</button><button className="secondary" value="next" disabled={busy}>Save and review next</button><button className="secondary" type="button" onClick={() => openLine(null)}>Cancel</button></div>
        </DraftForm></dialog>}
        <div className="toolbar template-line-filters">
          <input aria-label="Search template lines" placeholder="Find item, bag or code…" value={search} onChange={(e) => {
            setSearch(e.target.value);
            setCollapsedBags(new Set());
          }} />
          <label className="checkbox-label"><input type="checkbox" checked={needsReview} onChange={e => {
            setNeedsReview(e.target.checked);
            setCollapsedBags(new Set());
          }} />Needs review only</label>
          <div className="template-actions">
            <button className="secondary" disabled={!groups.size || ![...groups.keys()].some(bag => collapsedBags.has(bag))} onClick={() => setCollapsedBags(new Set())}>Expand all bags</button>
            <button className="secondary" disabled={!groups.size || [...groups.keys()].every(bag => collapsedBags.has(bag))} onClick={() => setCollapsedBags(new Set(groups.keys()))}>Collapse all bags</button>
          </div>
        </div>
        {!locked && <div className="bulk-line-actions">
          <button className="secondary" disabled={busy || !matchingIds.length} onClick={() => bulk.setIds(ids => [...new Set([...ids, ...matchingIds])])}>Select all matching lines</button>
          <span>{selectedLines.length} selected</span>
          <button className="secondary" disabled={busy || !selectedLines.length} onClick={bulk.clear}>Clear selection</button>
          <button className="secondary" disabled={busy || dirty || !selectedLines.some(line => !isTemplateLineReviewed(line) && !templateLineIssues(line).length)} onClick={() => void changeSelectedLines(false)}>Mark selected reviewed</button>
          <button className="secondary" disabled={busy || dirty || !selectedLines.length} onClick={() => void changeSelectedLines(true)}>Delete selected</button>
          {selectedLines.some(line => templateLineIssues(line).length > 0) && <small>Fix missing prices or invalid quantities before marking those lines reviewed.</small>}
          <span role="status">{bulk.running ? "Saving selected lines…" : bulk.message}</span>
        </div>}
        <div className="table-wrap"><table className="template-lines-table">
          <thead><tr><th>Item</th><th>Item ID</th><th>Pack breakdown</th><th>10 crew</th><th>20 crew</th><th>Sell / pack</th><th>Review</th><th>Actions</th></tr></thead>
          {[...groups.entries()].map(([bag, group]) => {
            const collapsed = collapsedBags.has(bag);
            return <tbody key={bag}>
              <tr className="template-bag-row"><th scope="rowgroup" colSpan={8}>
                <button type="button" className="template-bag-toggle" aria-expanded={!collapsed} onClick={() => toggleBag(bag)}>
                  <span className="template-bag-chevron" aria-hidden="true">
                    {collapsed ? <ChevronRight size={24} strokeWidth={2.5} /> : <ChevronDown size={24} strokeWidth={2.5} />}
                  </span>
                  <span className="bag-colour-swatch" style={{ backgroundColor: bagColour(group[0].line) }} aria-hidden="true" />
                  <strong>{bag || "Unassigned bag"}</strong>
                  <small>{group.length} {group.length === 1 ? "line" : "lines"}</small>
                </button>
              </th></tr>
              {!collapsed && group.map(({ line: i, position }) => {
                const maximum = templateMaximumPacks(i.attributes);
                const packs = (band: number) => i.attributes.requirement_unknown ? "—" : templateRequiredPacks(i,band);
                return <tr key={i.id} className="template-item-row">
                  <td data-label="Item">{!locked && <input type="checkbox" aria-label={`Select ${i.description}`} disabled={busy} checked={bulk.ids.includes(i.id)} onChange={() => bulk.toggle(i.id)} />} <strong>{i.description}</strong><small>
                    {typeof i.attributes.bag_colour === "string" && <span className="bag-colour-swatch" style={{ backgroundColor: bagColour(i) }} aria-label="Custom bag colour" />}
                    Position {position}
                  </small><small>{String(i.attributes.statutory_section ?? "")}</small>{(typeof i.attributes.primary_supplier_id==="string"||typeof i.attributes.primary_catalogue_product_id==="string")&&<small>Primary supplier · {vendorNames.get(String(i.attributes.primary_supplier_id??catalogueById.get(String(i.attributes.primary_catalogue_product_id))?.vendor_id??""))??"Supplier unavailable"}</small>}</td>
                  <td data-label="Item ID"><span className="item-code">{String(i.attributes.item_id || i.source_code)}</span></td>
                  <td data-label="Pack breakdown">{i.pack_description || "Not set"}</td>
                  <td data-label="10 crew">{packs(10)}</td><td data-label="20 crew">{packs(20)}</td>
                  <td data-label="Sell / pack">{i.attributes.price_missing ? "Price needs review" : packPrice.format(i.unit_price)}</td>
                  <td data-label="Review">{isTemplateLineReviewed(i) ? "Reviewed" : templateLineIssues(i).join(", ") || "Needs review"}</td>
                  <td data-label="Actions">{locked ? <details><summary>Crew quantities</summary>
                    <small>{i.scaling === "fixed" ? "Fixed quantity" : maximum === undefined ? "Scales by crew band" : `Scales up to ${maximum} packs`}</small>
                    {editableCrewBands.map(band => <small key={band}>{band} crew · {packs(band)} packs</small>)}
                  </details> : <div className="row-actions">
                    <button className="secondary compact" disabled={busy} onClick={() => openLine(i)}>Edit</button>
                    {isTemplateLineReviewed(i)&&!!i.attributes.item_id&&!!i.pack_description&&<button className="text-button" disabled={busy||dirty} onClick={()=>{
                      if(window.confirm(`Share the reviewed description and price for ${i.description} with the master catalogue and matching untouched draft lines?`)){
                        void command("share_reviewed_template_item",{item_id:i.id,expected_revision:i.edit_revision});
                      }
                    }}>Share reviewed item</button>}
                    <button className="text-button" disabled={busy} onClick={() => {
                      if (canLeave() && window.confirm(`Delete ${i.description} from this draft?`)) {
                        setEditing(null);
                        void command("delete_template_item", { template_id: template.id, item_id: i.id, expected_revision: i.edit_revision });
                      }
                    }}>Delete</button>
                  </div>}</td>
                </tr>;
              })}
            </tbody>;
          })}
        </table>{!groups.size && <p className="empty">No template lines match these filters.</p>}</div>
      </>}
      {!template && !creating && <div className="empty"><h3>Manage your kit lists</h3><p>Choose a version to review its requirements, or create a new draft.</p></div>}
    </section>
  </>;
}
