import colours from "./bag-colours.json";

export function bagColour(item: { location: string; attributes?: Record<string, unknown> }) {
  const custom = item.attributes?.bag_colour;
  if (typeof custom === "string" && /^#[0-9a-f]{6}$/i.test(custom)) return custom;
  return (colours as Record<string, string>)[item.location] ?? "#5787d4";
}
