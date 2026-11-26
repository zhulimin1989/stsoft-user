interface ChangelogEntry {
  version: string;
  date: string;
  added?: string[];
  changed?: string[];
  fixed?: string[];
}

const changelog: ChangelogEntry[] = [
  {
    version: "v0.3.0",
    date: "2026-03-20",
    added: [
      "新增 DeepSeek-R1 推理模型支持",
      "新增用量导出功能（CSV / JSON）",
      "控制台新增实时 Token 消耗监控面板",
    ],
    changed: [
      "优化智能路由算法，平均延迟降低 15%",
      "升级 Gemini 模型至 2.5 Pro 版本",
    ],
    fixed: [
      "修复流式输出在特定边缘情况下中断的问题",
      "修复计费面板日期筛选器的时区偏移",
    ],
  },
  {
    version: "v0.2.0",
    date: "2026-02-28",
    added: [
      "新增 Pro 订阅方案（$29/月）",
      "新增多供应商自动容灾切换",
      "支持 Qwen Max 和 Mistral Large 模型",
    ],
    changed: [
      "API Key 管理界面重新设计",
      "提升并发请求处理能力至 2x",
    ],
    fixed: [
      "修复 SSE 流在 Cloudflare 代理下偶发断连",
    ],
  },
  {
    version: "v0.1.0",
    date: "2026-01-15",
    added: [
      "睿动正式上线",
      "支持 OpenAI、Claude、Gemini、DeepSeek 模型接入",
      "统一 API 格式，兼容 OpenAI SDK",
      "PAYG 按量付费计费系统",
      "基础用量仪表盘",
    ],
  },
];

const sectionStyles: Record<string, { label: string; dotColor: string }> = {
  added: { label: "Added", dotColor: "bg-emerald-500" },
  changed: { label: "Changed", dotColor: "bg-amber-500" },
  fixed: { label: "Fixed", dotColor: "bg-blue-500" },
};

export function ChangelogPage() {
  return (
    <section className="mx-auto max-w-3xl px-4 py-24 lg:py-32">
      <h1 className="text-gradient text-4xl font-bold tracking-tight md:text-5xl">
        更新日志
      </h1>
      <p className="mt-4 text-muted-foreground">
        产品迭代记录，了解每个版本的新增、变更和修复。
      </p>

      {/* Timeline */}
      <div className="relative mt-12">
        {/* Vertical line */}
        <div className="absolute left-[7px] top-2 bottom-2 w-px bg-white/10" />

        <div className="space-y-12">
          {changelog.map((entry) => (
            <div key={entry.version} className="relative pl-8">
              {/* Dot */}
              <div className="absolute left-0 top-1.5 h-[15px] w-[15px] rounded-full border-2 border-neutral-400 bg-background" />

              <div>
                <div className="flex items-baseline gap-3">
                  <h2 className="text-xl font-bold text-foreground">{entry.version}</h2>
                  <time className="text-sm text-muted-foreground">
                    {entry.date}
                  </time>
                </div>

                <div className="mt-4 space-y-4">
                  {(["added", "changed", "fixed"] as const).map((section) => {
                    const items = entry[section];
                    if (!items || items.length === 0) return null;
                    const { label, dotColor } = sectionStyles[section];
                    return (
                      <div key={section}>
                        <h3 className="text-sm font-semibold text-foreground">
                          {label}
                        </h3>
                        <ul className="mt-2 space-y-1.5">
                          {items.map((item, i) => (
                            <li
                              key={i}
                              className="flex items-start gap-2 text-sm text-muted-foreground"
                            >
                              <span
                                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dotColor}`}
                              />
                              {item}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
