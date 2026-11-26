import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "@/components/ui/button";
import { X, CheckCircle, Clock, AlertTriangle } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatCurrencyCents } from "@/lib/format";
import type { OrderStatus } from "@ruidong/shared";

export interface PaymentModalProps {
  open: boolean;
  orderId: string;
  payUrl: string;
  channel: "WECHAT" | "ALIPAY" | "STRIPE" | "BALANCE";
  amountCents: number;
  currency?: string;
  onSuccess: () => void;
  onClose: () => void;
}

const POLL_INTERVAL = 3000; // 3 秒
const TIMEOUT_MS = 5 * 60 * 1000; // 5 分钟

export function PaymentModal({
  open,
  orderId,
  payUrl,
  channel,
  amountCents,
  currency,
  onSuccess,
  onClose,
}: PaymentModalProps) {
  const [status, setStatus] = useState<"pending" | "paid" | "failed" | "timeout">(
    "pending",
  );
  const [failReason, setFailReason] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!open) return;

    // 余额抵扣：订单已即时完成，直接显示成功并自动关闭
    if (channel === "BALANCE") {
      setStatus("paid");
      const timer = setTimeout(() => onSuccess(), 2000);
      return () => clearTimeout(timer);
    }

    setStatus("pending");
    startTimeRef.current = Date.now();

    // 轮询订单状态
    pollRef.current = setInterval(async () => {
      try {
        const data = await api.get<{ status: OrderStatus; paidAt: string | null; cancelReason: string | null }>(
          `/payment/orders/${orderId}/status`,
        );
        if (["PAID", "FULFILLING", "COMPLETED"].includes(data.status)) {
          setStatus("paid");
          cleanup();
          // 延迟 1.5s 显示成功动画后回调
          setTimeout(() => onSuccess(), 1500);
        } else if (["FAILED", "CANCELLED", "EXPIRED", "REFUND_FAILED"].includes(data.status)) {
          setStatus("failed");
          setFailReason(data.cancelReason || null);
          cleanup();
        }
      } catch {
        // 轮询失败忽略，下次重试
      }
    }, POLL_INTERVAL);

    // 5 分钟超时
    timeoutRef.current = setTimeout(() => {
      setStatus("timeout");
      if (pollRef.current) clearInterval(pollRef.current);
    }, TIMEOUT_MS);

    return cleanup;
  }, [open, orderId]);

  function cleanup() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }

  function handleClose() {
    cleanup();
    onClose();
  }

  if (!open) return null;

  const channelLabel =
    channel === "WECHAT" ? "微信" : channel === "ALIPAY" ? "支付宝" : channel === "STRIPE" ? "Stripe" : "余额抵扣";
  const channelColor =
    channel === "WECHAT" ? "#07C160" : channel === "ALIPAY" ? "#1677FF" : channel === "STRIPE" ? "#635BFF" : "#171717";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="relative w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        {/* 关闭按钮 */}
        <button
          onClick={handleClose}
          className="absolute right-4 top-4 rounded-full p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600"
        >
          <X className="h-5 w-5" />
        </button>

        {/* 标题 */}
        <h2 className="text-center text-lg font-semibold">
          {channelLabel}支付
        </h2>

        {/* 金额 */}
        <p className="mt-1 text-center text-2xl font-bold">
          {formatCurrencyCents(amountCents, currency)}
        </p>

        {/* 支付区域 */}
        <div className="mt-4 flex justify-center">
          {status === "paid" ? (
            <div className="flex h-52 w-52 flex-col items-center justify-center rounded-lg bg-green-50">
              <CheckCircle className="h-12 w-12 text-green-500" />
              <p className="mt-2 text-sm font-medium text-green-700">
                {channel === "BALANCE" ? "余额抵扣成功" : "支付成功"}
              </p>
            </div>
          ) : status === "failed" ? (
            <div className="flex h-52 w-52 flex-col items-center justify-center rounded-lg bg-red-50">
              <AlertTriangle className="h-12 w-12 text-red-500" />
              <p className="mt-2 text-sm font-medium text-red-700">
                支付失败
              </p>
              {failReason && (
                <p className="mt-1 max-w-[180px] text-center text-xs text-red-500">{failReason}</p>
              )}
              <p className="mt-1 text-xs text-neutral-400">请关闭后重新下单</p>
            </div>
          ) : status === "timeout" ? (
            <div className="flex h-52 w-52 flex-col items-center justify-center rounded-lg bg-neutral-50">
              <AlertTriangle className="h-12 w-12 text-amber-500" />
              <p className="mt-2 text-sm font-medium text-neutral-600">
                二维码已过期
              </p>
              <p className="mt-1 text-xs text-neutral-400">请关闭后重新下单</p>
            </div>
          ) : (
            <div className="rounded-lg border border-neutral-200 p-3">
              <QRCodeSVG
                value={payUrl}
                size={196}
                fgColor={channelColor}
                level="M"
              />
            </div>
          )}
        </div>

        {/* 提示文案 */}
        {status === "pending" && channel !== "BALANCE" && (
          <div className="mt-4 flex items-center justify-center gap-1.5 text-sm text-neutral-500">
            <Clock className="h-4 w-4 animate-pulse" />
            <span>
              请使用{channelLabel}扫码支付
            </span>
          </div>
        )}

        {/* 底部操作 */}
        <div className="mt-5 flex justify-center">
          <Button variant="outline" onClick={handleClose}>
            {status === "paid" ? "完成" : "取消支付"}
          </Button>
        </div>
      </div>
    </div>
  );
}
