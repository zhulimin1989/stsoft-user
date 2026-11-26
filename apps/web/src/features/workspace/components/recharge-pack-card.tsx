import { Link } from "react-router-dom";
import { isDomesticDeployment } from "@/features/auth/auth-config";
import { formatCurrencyCents } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { RechargePack } from "../types";

interface Props {
  packs: RechargePack[];
}

export function RechargePackCard({ packs }: Props) {
  const title = isDomesticDeployment() ? "快速充值" : "快速购买额度";
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {packs.map((p) => {
          const amount = Math.round(p.amountCents / 100);
          return (
            <Link
              key={p.amountCents}
              to={`/credits?amount=${amount}`}
              className={cn(
                "relative rounded-md border px-3 py-2.5 text-center transition-colors",
                p.recommended
                  ? "border-accent bg-accent/10 hover:bg-accent/20"
                  : "border-border hover:border-primary/30",
              )}
            >
              {p.recommended && (
                <span className="absolute -top-1.5 right-1.5 rounded-sm bg-accent px-1 py-px text-[9px] font-semibold text-accent-foreground">
                  推荐
                </span>
              )}
              <p className="text-base font-semibold text-foreground">{formatCurrencyCents(p.amountCents)}</p>
            </Link>
          );
        })}
        <Link
          to="/credits"
          className="rounded-md border border-dashed border-border px-3 py-2.5 text-center text-sm text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground"
        >
          自定义
        </Link>
      </div>
    </section>
  );
}
