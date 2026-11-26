import { api } from "@/lib/api-client";
import { getPlatformCurrency } from "@/lib/format";
import type {
  AvailablePaymentMethod,
  PaymentMethodChannel,
  PaymentMethodsResponse,
} from "@ruidong/shared";

export type CheckoutChannel = PaymentMethodChannel;
export type CheckoutPaymentMethod = AvailablePaymentMethod;

export async function fetchPaymentMethods(params: {
  orderType: "SUBSCRIPTION" | "BOOSTER_PACK" | "RECHARGE" | "BUNDLE";
  productId?: string | null;
  currency?: string | null;
}): Promise<CheckoutPaymentMethod[]> {
  const query = new URLSearchParams({ orderType: params.orderType });
  if (params.productId) query.set("productId", params.productId);
  query.set("currency", params.currency || getPlatformCurrency());

  const result = await api.get<PaymentMethodsResponse>(
    `/payment/methods?${query.toString()}`,
    { skipAuthRedirect: true, skipTenantHeader: true },
  );
  return Array.isArray(result.methods) ? result.methods : [];
}

export function selectPaymentMethod(
  methods: CheckoutPaymentMethod[],
  channel: CheckoutChannel | null,
): CheckoutPaymentMethod | null {
  return methods.find((method) => method.channel === channel) ?? methods[0] ?? null;
}
