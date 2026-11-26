import { Link } from "react-router-dom";

interface BlogPost {
  slug: string;
  title: string;
  summary: string;
  date: string;
  category: string;
}

const posts: BlogPost[] = [
  {
    slug: "why-unified-llm-gateway",
    title: "为什么你需要一个统一的 LLM API 网关？",
    summary:
      "随着大模型供应商越来越多，直接对接每个 API 带来了巨大的工程复杂度。本文探讨统一网关如何简化开发流程、降低运维成本并提高系统可靠性。",
    date: "2026-03-20",
    category: "技术洞察",
  },
  {
    slug: "deepseek-v3-benchmark",
    title: "DeepSeek V3 深度测评：性价比之王？",
    summary:
      "我们对 DeepSeek V3 进行了全面测评，包括代码生成、中文理解、数学推理等多个维度。结果显示其在性价比上远超同级竞品。",
    date: "2026-03-12",
    category: "模型测评",
  },
  {
    slug: "multi-provider-failover",
    title: "多供应商容灾：如何实现 AI 服务零停机",
    summary:
      "当单一模型供应商出现故障时，你的应用如何保持可用？本文分享睿动的多供应商容灾架构设计和最佳实践。",
    date: "2026-03-05",
    category: "架构设计",
  },
];

export function BlogPage() {
  return (
    <section className="mx-auto max-w-3xl px-4 py-24 lg:py-32">
      <h1 className="text-gradient text-4xl font-bold tracking-tight md:text-5xl">博客</h1>
      <p className="mt-4 text-muted-foreground">
        技术洞察、产品动态、模型测评。
      </p>

      <div className="mt-12 divide-y divide-white/[0.06]">
        {posts.map((post) => (
          <article key={post.slug} className="py-8 first:pt-0 last:pb-0">
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              <time>{post.date}</time>
              <span className="rounded-md border border-white/10 px-2 py-0.5 text-xs">
                {post.category}
              </span>
            </div>
            <h2 className="mt-2 text-xl font-semibold tracking-tight text-foreground">
              <Link
                to={`/blog/${post.slug}`}
                className="transition-colors hover:text-muted-foreground"
              >
                {post.title}
              </Link>
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {post.summary}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
