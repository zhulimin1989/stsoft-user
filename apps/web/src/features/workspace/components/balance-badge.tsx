import { Wallet } from "lucide-react";
import { Link } from "react-router-dom";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { cn } from "@/lib/utils";
import { currencySymbol, formatCurrencyCents } from "@/lib/format";
import { LOW_BALANCE_THRESHOLD_CENTS } from "../constants";

interface BalanceBadgeProps {
  balanceCents: number | null;
  showLabel?: boolean;
}

export function BalanceBadge({ balanceCents, showLabel = false }: BalanceBadgeProps) {
  const label = isDomesticDeployment() ? "金额" : "额度";
  const state =
    balanceCents === null
      ? null
      : balanceCents === 0
        ? "empty"
        : balanceCents < LOW_BALANCE_THRESHOLD_CENTS
          ? "low"
          : "normal";

  // TODO: token-ize warm-brown text colors (#8A5726, #8C3F3A) when web globals.css
  // adopts --gold-text / --warning-text from admin tokens.css.
  return (
    <Link
      to="/credits"
      data-testid="balance-badge"
      data-state={state ?? undefined}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors",
        state === null && "bg-muted text-muted-foreground hover:bg-muted/80",
        state === "normal" && "bg-accent/20 text-[#8A5726] hover:bg-accent/30",
        state === "low" && "bg-chart-5/20 text-[#8A5726] hover:bg-chart-5/30",
        state === "empty" &&
          "bg-destructive/15 text-destructive hover:bg-destructive/25",
      )}
    >
      <Wallet className="h-3 w-3" />
      {showLabel ? <span>{label}</span> : null}
      {balanceCents === null ? `${currencySymbol()}--` : formatCurrencyCents(balanceCents)}
    </Link>
  );
}
