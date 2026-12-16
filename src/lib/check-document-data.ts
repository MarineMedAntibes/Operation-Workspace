import { quantities } from "./rules";
import type { Workspace } from "./types";
import { checkItemsInWorkbookOrder } from "./workbook-order";
import { bagColour } from "./bag-colour";
import { expiryText } from "./check-workflow";

export const directoryHeaders = ["Item ID", "Medicine & dose", "Dose / route", "Type of drug & uses", "Side effects", "Qty", "Qty breakdown", "Expiry dates", "Flags", "Bag location"];

export function directoryRows(data: Workspace, checkId: string) {
  return checkItemsInWorkbookOrder(data, checkId).map(item => {
    const attrs = item.attributes ?? {};
    const batches = data.batches.filter(batch => batch.check_item_id === item.id && !batch.voided_at && batch.kind !== "removed");
    const flags = [attrs.ned && "NED", attrs.refrigerated && "Refrigerated", attrs.masters_safe && "Master’s Safe",
      attrs.flammable && "Flammable", attrs.substitute_description && "Substitute"].filter(Boolean).join("; ");
    const bag = item.location || "Unassigned bag";
    const type = /\[([ME])\](?:\s*\||$)/i.exec([attrs.item_type,attrs.item_id,item.source_code].filter(Boolean).join(" | "))?.[1]?.toUpperCase();
    return {
      id:item.id, bag, colour:bagColour(item),
      group:type==="M" ? "Medication" : type==="E" ? "Equipment" : "Kit items",
      values:[
        String(attrs.item_id||item.source_code),item.description,String(attrs.dose_route??""),
        String(attrs.uses??""),String(attrs.side_effects??""),quantities(item,data.batches).final,item.pack_description,
        batches.map(batch=>`${batch.quantity} × ${batch.no_expiry?"NED":expiryText(batch.expiry)}`).join("; ")||"—",
        flags,bag,
      ],
    };
  });
}

export const replacedItemHeaders = ["Item ID", "Item", "Bag", "Kept", "Removed", "Replacement packs", "Supplied", "Price / pack", "Planned value"];

export function replacedItemRows(data: Workspace, checkId: string) {
  return checkItemsInWorkbookOrder(data, checkId).flatMap(item => {
    const q = quantities(item, data.batches);
    const removed = data.batches.filter(batch => batch.check_item_id === item.id && !batch.voided_at && batch.kind === "removed")
      .reduce((total, batch) => total + Number(batch.quantity), 0);
    if (!q.needed && !removed) return [];
    const price = item.attributes?.oxygen_pricing_action === "new_set" ? 775 : Number(item.unit_price);
    return [[String(item.attributes?.item_id || item.source_code), item.description, item.location,
      q.kept, removed, q.needed, q.supplied, price, q.needed * price]];
  });
}
