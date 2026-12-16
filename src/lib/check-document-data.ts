import { quantities } from "./rules";
import type { Workspace } from "./types";
import { checkItemsInWorkbookOrder } from "./workbook-order";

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
