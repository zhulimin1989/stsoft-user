import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Search, Filter, AlertCircle } from "lucide-react";
import { formatTokens } from "@/lib/format";
import type { RecentCall } from "@/features/workspace/types";
import { fetchApiUsageItemsForDays } from "@/features/workspace/api-usage";

export default function LogsPage() {
  const [calls, setCalls] = useState<RecentCall[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "success" | "error">("all");

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const items = await fetchApiUsageItemsForDays(30, { maxPages: 10 });
        if (!active) return;
        setCalls(items.map((item) => ({
          id: item.id,
          timestamp: item.createdAt,
          keyName: item.apiKeyId ? `API Key ${item.apiKeyId.slice(0, 8)}` : "API Key",
          model: item.model ?? "-",
          totalTokens: item.totalTokens ?? 0,
          status: "success",
        })));
        setError(false);
      } catch {
        if (!active) return;
        setError(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const filtered = calls.filter((c) => {
    if (statusFilter !== "all" && c.status !== statusFilter) return false;
    if (keyword && !c.model.toLowerCase().includes(keyword.toLowerCase()) && !c.keyName.toLowerCase().includes(keyword.toLowerCase())) {
      return false;
    }
    return true;
  });

  return (
    <div className="p-6">
      <header className="mb-6">
        <h1 className="text-[22px] font-semibold text-foreground">调用日志</h1>
        <p className="mt-1 text-sm text-muted-foreground">查看 API Key 的实时调用记录与耗时</p>
      </header>

      {/* 筛选条 */}
      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索模型或 Key 名称"
            className="h-9 w-full rounded-md border border-input bg-card pl-9 pr-3 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        <div className="flex items-center gap-1.5 text-sm">
          <Filter className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-muted-foreground">状态</span>
          {(["all", "success", "error"] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`rounded-md px-3 py-1.5 text-xs transition-colors ${
                statusFilter === s
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {s === "all" ? "全部" : s === "success" ? "成功" : "失败"}
            </button>
          ))}
        </div>
      </div>

      {/* 列表 */}
      <section className="rounded-lg border border-border bg-card">
        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-12 animate-pulse rounded bg-muted" />
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 py-16 text-sm text-muted-foreground">
            <AlertCircle className="h-6 w-6 text-destructive" />
            <p>调用记录加载失败</p>
            <Link to="/activity" className="text-xs text-primary hover:underline">
              查看用量统计 →
            </Link>
          </div>
        ) : filtered.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {calls.length === 0 ? "暂无调用记录" : "无符合筛选条件的记录"}
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="border-b border-border bg-muted/50 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="p-3 text-left font-medium">时间</th>
                <th className="p-3 text-left font-medium">Key</th>
                <th className="p-3 text-left font-medium">模型</th>
                <th className="p-3 text-right font-medium">Token</th>
                <th className="p-3 text-right font-medium">状态</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => (
                <tr key={c.id} className="border-b border-border last:border-0 hover:bg-muted/30">
                  <td className="p-3 text-muted-foreground">
                    {new Date(c.timestamp).toLocaleString("zh-CN")}
                  </td>
                  <td className="p-3 font-mono text-xs text-foreground">{c.keyName}</td>
                  <td className="p-3 text-foreground">{c.model}</td>
                  <td className="p-3 text-right font-mono text-foreground">
                    {formatTokens(c.totalTokens)}
                  </td>
                  <td className="p-3 text-right">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] ${
                        c.status === "success"
                          ? "bg-chart-3/15 text-chart-3"
                          : "bg-destructive/15 text-destructive"
                      }`}
                    >
                      {c.status === "success" ? "成功" : "失败"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
