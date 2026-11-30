import { parseDelimited } from "./reconciliation";

export function parseIpaidActivity(csv: string) {
  const [headers, ...rows] = parseDelimited(csv.replace(/^\uFEFF/, ""));
  const required = ["Client ID", "Client name", "Activity tag", "Paid invoices 2025", "Paid invoices 2026", "Last paid invoice"];
  const columns = required.map(header => headers?.indexOf(header) ?? -1);
  if (columns.some(column => column < 0) || !rows.length || rows.length > 25000) {
    throw new Error("Choose the iPaidThat activity tags CSV export.");
  }
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const [source_id, name, activity_tag, paid2025, paid2026, date] = columns.map(column => (row[column] ?? "").trim());
    const validDate = !date || (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date);
    if (!source_id || !name || seen.has(source_id) || !["Active", "Non-active"].includes(activity_tag) ||
      !/^\d{1,9}$/.test(paid2025) || !/^\d{1,9}$/.test(paid2026) || !validDate) {
      throw new Error(`Invalid or duplicate activity record at CSV row ${index + 2}.`);
    }
    seen.add(source_id);
    return { source_id, name, activity_tag, paid_invoices_2025: Number(paid2025), paid_invoices_2026: Number(paid2026), last_paid_invoice: date || null };
  });
}
