import type { CheckItem } from "./types";

export const oxygenTestPrices = { test_40_month: 355, hydro_test: 395 } as const;
export const oxygenSetPrice = 775;

export function isOxygenSetLine(item: CheckItem) {
  return item.attributes?.oxygen_set === true ||
    (/\boxygen\b/i.test(item.description) && (/\b(set|kit|complete)\b/i.test(item.description) || Number(item.unit_price)===775));
}

export function oxygenCharges(replacement: string, tests: string[]) {
  if (replacement === "new_set") {
    return [{ key: "oxygen-set", description: "Complete new oxygen set (masks, regulator and bag)", kind: "goods" as const, price: oxygenSetPrice }];
  }
  return tests.flatMap((test, index) => {
    if (test !== "test_40_month" && test !== "hydro_test") return [];
    const label = test === "hydro_test" ? "Hydro test" : "40-month test";
    return [{ key: `oxygen-cylinder-${index+1}`, description: `Oxygen cylinder ${index+1}: ${label}`, kind: "service" as const, price: oxygenTestPrices[test] }];
  });
}
