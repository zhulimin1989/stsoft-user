import { CreditCard, QrCode } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CheckoutChannel, CheckoutPaymentMethod } from "@/lib/payment-methods";

const METHOD_META: Record<CheckoutChannel, {
  icon: typeof QrCode;
  description: string;
}> = {
  ALIPAY: {
    description: "扫码支付",
    icon: QrCode,
  },
  STRIPE: {
    description: "Stripe Checkout",
    icon: CreditCard,
  },
};

export function PaymentMethodSelector({
  methods,
  value,
  onChange,
  disabled,
  className,
}: {
  methods: CheckoutPaymentMethod[];
  value: CheckoutChannel | null;
  onChange: (channel: CheckoutChannel) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-2 sm:grid-cols-2", className)}>
      {methods.map((method) => {
        const selected = value === method.channel;
        const meta = METHOD_META[method.channel];
        const Icon = meta.icon;
        return (
          <button
            key={method.channel}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onChange(method.channel)}
            className={cn(
              "flex min-h-14 items-center gap-3 rounded-lg border px-4 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60",
              selected
                ? "border-[#0E2A47] bg-[#0E2A47] text-white"
                : "border-[#DDE2EA] bg-white text-[#0A0F1A] hover:border-[#0E2A47]/50 hover:bg-[#F6F8FA]",
            )}
          >
            <span
              className={cn(
                "flex h-8 w-8 shrink-0 items-center justify-center rounded-md",
                selected ? "bg-white/15" : "bg-[#EEF2F7]",
              )}
            >
              <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{method.label}</span>
              <span className={cn("mt-0.5 block text-xs", selected ? "text-white/75" : "text-[#6B7280]")}>
                {meta.description}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
