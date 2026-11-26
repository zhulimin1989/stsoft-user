import {
  currencySymbol,
  getPlatformCurrency,
  normalizeCurrencyCode,
} from "@/lib/format";

export const DOC_CURRENCY_CODE_PLACEHOLDER = "__RAYTONE_PLATFORM_CURRENCY_CODE__";
export const DOC_CURRENCY_SYMBOL_PLACEHOLDER = "__RAYTONE_PLATFORM_CURRENCY_SYMBOL__";

/**
 * Guide sources are static HTML, but pricing is denominated in the currency of
 * the current deployment. Replace only explicit guide placeholders at render
 * time; legal and deployment-specific source selection remains unchanged.
 */
export function rewriteDocCurrencyPlaceholders(
  html: string,
  currency = getPlatformCurrency(),
): string {
  const normalizedCurrency = normalizeCurrencyCode(currency);
  return html
    .split(DOC_CURRENCY_CODE_PLACEHOLDER)
    .join(normalizedCurrency.toUpperCase())
    .split(DOC_CURRENCY_SYMBOL_PLACEHOLDER)
    .join(currencySymbol(normalizedCurrency));
}
