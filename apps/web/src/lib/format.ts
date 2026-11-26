import { getRuntimePlatformConfig } from "@/features/auth/auth-config";

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(0)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return n.toString();
}

const DEFAULT_PLATFORM_CURRENCY = "usd";
const DECIMAL_SUM_SCALE = 12;
const CURRENCY_SYMBOLS: Record<string, string> = {
  cny: "¥",
  eur: "€",
  gbp: "£",
  hkd: "HK$",
  jpy: "¥",
  sgd: "S$",
  usd: "$",
};

function normalizePlainDecimalText(text: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(text)) return "0";
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [integerRaw, fractionRaw = ""] = unsigned.split(".");
  const integer = integerRaw.replace(/^0+(?=\d)/, "") || "0";
  const fraction = fractionRaw.slice(0, DECIMAL_SUM_SCALE).replace(/0+$/, "");
  if (integer === "0" && !fraction) return "0";
  return `${negative ? "-" : ""}${integer}${fraction ? `.${fraction}` : ""}`;
}

function formatNumberDecimal(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return normalizePlainDecimalText(value.toFixed(DECIMAL_SUM_SCALE));
}

export function normalizeCurrencyCode(value?: string | null): string {
  const normalized = String(value ?? "").trim().toLowerCase();
  return /^[a-z]{3}$/.test(normalized) ? normalized : DEFAULT_PLATFORM_CURRENCY;
}

export function getPlatformCurrency(): string {
  return normalizeCurrencyCode(
    getRuntimePlatformConfig().currency ??
      import.meta.env.VITE_PLATFORM_CURRENCY ??
      import.meta.env.VITE_BILLING_CURRENCY ??
      import.meta.env.VITE_CURRENCY,
  );
}

export function currencySymbol(currency = getPlatformCurrency()): string {
  const normalized = normalizeCurrencyCode(currency);
  return CURRENCY_SYMBOLS[normalized] ?? `${normalized.toUpperCase()} `;
}

export function formatPrice(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function formatUsdCost(usd: number): string {
  if (usd !== 0 && Math.abs(usd) < 0.01) return usd.toFixed(6);
  return usd.toFixed(2);
}

export function formatExactDecimal(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "0";
  if (typeof value === "number") return formatNumberDecimal(value);

  const raw = String(value).trim();
  if (!raw) return "0";

  let text = raw;
  if (/e/i.test(text)) {
    const amount = Number(text);
    return formatNumberDecimal(amount);
  }

  return normalizePlainDecimalText(text);
}

export function formatCurrencyCents(
  cents: number | null | undefined,
  currency = getPlatformCurrency(),
): string {
  const amount = Number(cents ?? 0) / 100;
  return `${currencySymbol(currency)}${amount.toFixed(2)}`;
}

export function formatCurrencyBalance(
  value: number | string | null | undefined,
  currency = getPlatformCurrency(),
): string {
  const amount = Number(value ?? 0);
  return `${currencySymbol(currency)}${Number.isFinite(amount) ? amount.toFixed(2) : "0.00"}`;
}

export function formatCurrencyUsageCost(
  value: number | string | null | undefined,
  currency = getPlatformCurrency(),
): string {
  return formatCurrencyFixedDecimal(value, currency);
}

export function formatCurrencyFixedDecimal(
  value: number | string | null | undefined,
  currency = getPlatformCurrency(),
): string {
  const amount = Number(value ?? 0);
  return `${currencySymbol(currency)}${Number.isFinite(amount) ? amount.toFixed(5) : "0.00000"}`;
}

export function formatCurrencyDetail(
  value: number | string | null | undefined,
  currency = getPlatformCurrency(),
): string {
  return `${currencySymbol(currency)}${formatExactDecimal(value)}`;
}

export function sumExactDecimals(values: Array<number | string | null | undefined>): string {
  const multiplier = BigInt(`1${"0".repeat(DECIMAL_SUM_SCALE)}`);
  let total = 0n;

  for (const value of values) {
    const normalized = formatExactDecimal(value);
    const negative = normalized.startsWith("-");
    const unsigned = negative ? normalized.slice(1) : normalized;
    const [integerPart, fractionPart = ""] = unsigned.split(".");
    const integerUnits = BigInt(integerPart || "0") * multiplier;
    const fractionUnits = BigInt(
      fractionPart.padEnd(DECIMAL_SUM_SCALE, "0").slice(0, DECIMAL_SUM_SCALE) || "0",
    );
    total += (negative ? -1n : 1n) * (integerUnits + fractionUnits);
  }

  const negative = total < 0n;
  const abs = negative ? -total : total;
  const integer = abs / multiplier;
  const fraction = String(abs % multiplier).padStart(DECIMAL_SUM_SCALE, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${integer}${fraction ? `.${fraction}` : ""}`;
}
