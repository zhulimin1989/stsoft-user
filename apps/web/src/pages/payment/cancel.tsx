import { Link, useSearchParams } from "react-router-dom";
import { XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import {
  API_CREDITS_RETURN_TO,
  paymentReturnButtonLabel,
  safePaymentReturnTo,
} from "@/pages/payment/payment-return";

export function PaymentCancelPage() {
  const [searchParams] = useSearchParams();
  const orderId = searchParams.get("order_id");
  const returnTo = safePaymentReturnTo(searchParams.get("returnTo"), API_CREDITS_RETURN_TO);
  const [syncState, setSyncState] = useState<"idle" | "syncing" | "done" | "failed">("idle");

  useEffect(() => {
    if (!orderId) return;

    let cancelled = false;
    setSyncState("syncing");
    api
      .post<null>(`/payment/orders/${encodeURIComponent(orderId)}/cancel`, {})
      .then(() => {
        if (!cancelled) setSyncState("done");
      })
      .catch(() => {
        if (!cancelled) setSyncState("failed");
      });

    return () => {
      cancelled = true;
    };
  }, [orderId]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 text-center">
      <XCircle className="h-16 w-16 text-neutral-400" />
      <h1 className="mt-6 text-3xl font-bold text-neutral-900">
        支付已取消
      </h1>
      <p className="mt-3 text-lg text-neutral-500">
        您可以稍后再试，或选择其他支付方式。
      </p>
      {syncState === "syncing" ? (
        <p className="mt-2 text-sm text-neutral-400">正在同步订单状态...</p>
      ) : null}
      {syncState === "done" ? (
        <p className="mt-2 text-sm text-neutral-400">订单已标记为取消。</p>
      ) : null}
      {syncState === "failed" ? (
        <p className="mt-2 text-sm text-neutral-400">订单状态稍后会自动刷新。</p>
      ) : null}
      <Link to={returnTo} className="mt-8">
        <Button variant="outline" size="lg">{paymentReturnButtonLabel(returnTo, "返回额度页")}</Button>
      </Link>
    </div>
  );
}
