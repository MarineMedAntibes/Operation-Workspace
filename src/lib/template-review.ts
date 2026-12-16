import type { TemplateItem } from "./types";
import { requiredPacks } from "./rules";

export const templateCrewBands = [10, 20, 30, 40, 60] as const;
export const editableCrewBands = [10, 20, 30, 40, 50, 60] as const;

export function templateCrewQuantity(attributes: TemplateItem["attributes"], band: number) {
  const value = (attributes.crew_packs as Record<string, unknown> | undefined)?.[band];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1000000 ? value : undefined;
}

export function templateRequiredPacks(line: TemplateItem, crew: number) {
  const band = editableCrewBands.find(value => crew <= value);
  const explicit = band === undefined ? undefined : templateCrewQuantity(line.attributes, band);
  return explicit ?? requiredPacks(Number(line.baseline_packs), line.scaling, crew, templateMaximumPacks(line.attributes));
}

export function templateMaximumPacks(attributes: TemplateItem["attributes"]) {
  const maximum = attributes.maximum_packs;
  return typeof maximum === "number" && Number.isInteger(maximum) && maximum >= 0 ? maximum : undefined;
}

export function templatePriceKey(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").toLowerCase() : "";
}

export function reviewedCatalogueItemKey(value: unknown) {
  return templatePriceKey(value).replace(/ \(cat [^)]+\)/, "");
}

export function templateLineIssues(line: TemplateItem) {
  const issues: string[] = [];
  if (line.attributes.price_missing === true) issues.push("Missing sell price");
  if (line.attributes.requirement_unknown === true) issues.push("Missing quantity");
  if (line.scaling === "fixed" && !Number.isInteger(Number(line.baseline_packs))) issues.push("Fixed quantity must be whole packs");
  return issues;
}

export function isTemplateLineReviewed(line: TemplateItem) {
  return line.attributes.price_quantity_reviewed === true && templateLineIssues(line).length === 0;
}
