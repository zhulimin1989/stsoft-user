import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";

interface BenchmarkData {
  model: string;
  ttft: number;
  throughput: number;
  totalLatency: number;
  qualityScore: number;
}

const benchmarkData: BenchmarkData[] = [
  { model: "GPT-4o", ttft: 320, throughput: 82, totalLatency: 3.2, qualityScore: 92 },
  { model: "Claude Sonnet 4.6", ttft: 280, throughput: 95, totalLatency: 2.8, qualityScore: 94 },
  { model: "Gemini 2.5 Pro", ttft: 350, throughput: 78, totalLatency: 3.5, qualityScore: 91 },
  { model: "DeepSeek V3", ttft: 180, throughput: 120, totalLatency: 1.8, qualityScore: 88 },
  { model: "DeepSeek-R1", ttft: 420, throughput: 65, totalLatency: 5.2, qualityScore: 90 },
  { model: "Qwen Max", ttft: 260, throughput: 88, totalLatency: 2.6, qualityScore: 87 },
];

const throughputChartData = benchmarkData.map((d) => ({
  name: d.model,
  "吞吐量 (tokens/s)": d.throughput,
  "质量评分": d.qualityScore,
}));

const latencyChartData = benchmarkData.map((d) => ({
  name: d.model,
  "TTFT (ms)": d.ttft,
}));

const tooltipStyle = {
  backgroundColor: "oklch(0.13 0 0)",
  border: "1px solid oklch(1 0 0 / 0.1)",
  borderRadius: "8px",
  color: "#e5e5e5",
};

export function BenchmarkPage() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-24 lg:py-32">
      {/* Header */}
      <div className="text-center">
        <h1 className="text-gradient text-4xl font-bold tracking-tight md:text-5xl">
          Benchmark 对比
        </h1>
        <p className="mt-4 text-muted-foreground">
          通过睿动网关实测各模型性能表现，帮你做出最优选择。
        </p>
      </div>

      {/* Data Table */}
      <div className="mt-12 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/[0.06]">
              <th className="pb-3 pr-4 font-medium text-muted-foreground">模型</th>
              <th className="pb-3 pr-4 text-right font-medium text-muted-foreground">TTFT (ms)</th>
              <th className="pb-3 pr-4 text-right font-medium text-muted-foreground">吞吐量 (tokens/s)</th>
              <th className="pb-3 pr-4 text-right font-medium text-muted-foreground">总延迟 (s)</th>
              <th className="pb-3 text-right font-medium text-muted-foreground">质量评分</th>
            </tr>
          </thead>
          <tbody>
            {benchmarkData.map((row) => (
              <tr key={row.model} className="border-b border-white/[0.04] last:border-0">
                <td className="py-3 pr-4 font-medium text-foreground">{row.model}</td>
                <td className="py-3 pr-4 text-right tabular-nums text-muted-foreground">{row.ttft}</td>
                <td className="py-3 pr-4 text-right tabular-nums text-muted-foreground">{row.throughput}</td>
                <td className="py-3 pr-4 text-right tabular-nums text-muted-foreground">{row.totalLatency}</td>
                <td className="py-3 text-right tabular-nums text-muted-foreground">{row.qualityScore}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Charts */}
      <div className="mt-16 grid gap-12 lg:grid-cols-2">
        <div>
          <h3 className="mb-6 text-lg font-semibold text-foreground">吞吐量 & 质量评分</h3>
          <ResponsiveContainer width="100%" height={320}>
            <BarChart data={throughputChartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="oklch(1 0 0 / 0.06)" />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#737373" }} angle={-20} textAnchor="end" height={60} />
              <YAxis tick={{ fontSize: 12, fill: "#737373" }} />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend wrapperStyle={{ color: "#a3a3a3" }} />
              <Bar dataKey="吞吐量 (tokens/s)" fill="#818cf8" radius={[4, 4, 0, 0]} />
              <Bar dataKey="质量评分" fill="#a78bfa" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div>
          <h3 className="mb-6 text-lg font-semibold text-foreground">首 Token 延迟 (TTFT)</h3>
          <ResponsiveContainer width="100%" height={320}>
            <BarChart data={latencyChartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="oklch(1 0 0 / 0.06)" />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#737373" }} angle={-20} textAnchor="end" height={60} />
              <YAxis tick={{ fontSize: 12, fill: "#737373" }} unit=" ms" />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="TTFT (ms)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Methodology */}
      <div className="card-glow mt-16 rounded-xl bg-card p-8">
        <h3 className="text-lg font-semibold text-foreground">测试方法</h3>
        <ul className="mt-4 space-y-2 text-sm leading-relaxed text-muted-foreground">
          <li>
            <strong className="text-foreground">测试环境：</strong>
            通过睿动 API 网关发起请求，服务器部署在亚太区域。
          </li>
          <li>
            <strong className="text-foreground">测试 Prompt：</strong>
            标准化 Prompt（约 500 tokens），要求生成约 200 tokens 回复。
          </li>
          <li>
            <strong className="text-foreground">TTFT：</strong>
            从请求发出到收到第一个 Token 的时间（毫秒），取 50 次请求的 P50 值。
          </li>
          <li>
            <strong className="text-foreground">吞吐量：</strong>
            生成阶段每秒输出的 Token 数量。
          </li>
          <li>
            <strong className="text-foreground">质量评分：</strong>
            基于 MT-Bench 评测框架，满分 100 分。
          </li>
          <li>
            <strong className="text-foreground">更新频率：</strong>
            数据每周更新，最近测试时间 2026 年 3 月。
          </li>
        </ul>
      </div>
    </section>
  );
}
