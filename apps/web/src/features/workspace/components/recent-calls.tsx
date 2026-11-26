import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import type { RecentCall } from "../types";

interface Props {
  calls: RecentCall[];
  unavailable?: boolean;
}

export function RecentCalls({ calls, unavailable }: Props) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">最近调用</h3>
        <Link to="/usage" className="text-xs text-muted-foreground hover:text-foreground">
          完整记录 →
        </Link>
      </div>
      {unavailable ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">
          最近调用加载失败
        </p>
      ) : calls.length === 0 ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">暂无调用记录</p>
      ) : (
        <ul className="mt-3 divide-y divide-border text-xs">
          {calls.slice(0, 5).map((c) => (
            <li key={c.id} className="flex items-center justify-between py-2">
              <div className="min-w-0">
                <p className="truncate text-foreground">{c.model}</p>
                <p className="text-[10px] text-muted-foreground">
                  {c.keyName} · {new Date(c.timestamp).toLocaleTimeString("zh-CN")}
                </p>
              </div>
              <div className="text-right">
                <p className="text-foreground">{c.totalTokens.toLocaleString()} tok</p>
                <p className={cn(c.status === "success" ? "text-chart-3" : "text-destructive")}>
                  {c.status === "success" ? "成功" : "失败"}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
