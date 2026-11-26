export const API_WORKBENCH_RETURN_TO = "/activity";
export const API_CREDITS_RETURN_TO = "/credits";
export const TOKEN_PLAN_QUOTA_RETURN_TO = "/subscription/raytone/quota";
export const TOKEN_PLAN_BENEFITS_RETURN_TO = "/subscription/raytone/benefits";
export const TOKEN_PLAN_VENDOR_PURCHASED_RETURN_TO = "/subscription/vendor/purchased";
export const TOKEN_PLAN_VENDOR_MARKET_RETURN_TO = "/subscription/vendor/market";

export function safePaymentReturnTo(value: string | null, fallback: string): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;
  return trimmed;
}

export function paymentResultPath(path: "/payment/success" | "/payment/cancel", returnTo: string): string {
  const params = new URLSearchParams({ returnTo });
  return `${path}?${params.toString()}`;
}

export function absolutePaymentResultUrl(
  origin: string,
  path: "/payment/success" | "/payment/cancel",
  returnTo: string,
): string {
  return `${origin}${paymentResultPath(path, returnTo)}`;
}

export function paymentReturnButtonLabel(returnTo: string, fallback: string): string {
  return returnTo.startsWith("/subscription") ? "返回 TokenPlan" : fallback;
}
