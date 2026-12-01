export type Currency = "eur" | "usd";

export const CURRENCY_LABEL: Record<Currency, string> = {
  eur: "EUR",
  usd: "USD",
};
export const CURRENCY_SYMBOL: Record<Currency, string> = { eur: "€", usd: "$" };

export function parseCurrency(value: unknown): Currency | null {
  return value === "eur" || value === "usd" ? value : null;
}
