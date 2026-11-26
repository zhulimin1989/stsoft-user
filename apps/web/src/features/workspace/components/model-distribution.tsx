import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";

interface Props {
  modelUsage: { model: string; tokens: number }[];
}

const COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

export function ModelDistribution({ modelUsage }: Props) {
  const total = modelUsage.reduce((s, m) => s + m.tokens, 0);
  const top3 = modelUsage.slice(0, 3);

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">模型用量分布</h3>
      {modelUsage.length === 0 ? (
        <p className="mt-6 text-center text-sm text-muted-foreground">暂无模型数据</p>
      ) : (
        <div className="mt-3 flex items-center gap-4">
          <div className="h-32 w-32 shrink-0">
            <ResponsiveContainer>
              <PieChart>
                <Pie data={modelUsage} dataKey="tokens" innerRadius={32} outerRadius={56} stroke="none">
                  {modelUsage.map((m, i) => (
                    <Cell key={m.model} fill={COLORS[i % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    background: "var(--card)",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    fontSize: 12,
                  }}
                  formatter={(v: number) => [v.toLocaleString(), "Token"]}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="flex-1 space-y-1.5">
            {top3.map((m, i) => (
              <li key={m.model} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-foreground">
                  <span
                    className="h-2 w-2 rounded-sm"
                    style={{ background: COLORS[i] }}
                  />
                  {m.model}
                </span>
                <span className="text-muted-foreground">
                  {total > 0 ? `${((m.tokens / total) * 100).toFixed(1)}%` : "—"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
