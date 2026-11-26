import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useReveal } from "@/hooks/use-reveal";
import {
  Shield,
  Zap,
  BarChart3,
  RefreshCw,
  Globe,
  Brain,
} from "lucide-react";

const features = [
  {
    icon: Globe,
    title: "一个 API，所有模型",
    description:
      "统一接入 OpenAI、Claude、Gemini、DeepSeek、Qwen 等所有主流大模型，一个 Key 搞定一切。",
  },
  {
    icon: RefreshCw,
    title: "多供应商容灾",
    description:
      "智能负载均衡 + 自动故障切换。一个供应商出问题，无缝切换到备用通道，零停机。",
  },
  {
    icon: BarChart3,
    title: "透明计费",
    description:
      "每个请求的 Token 消耗、费用清晰可追踪。多维度用量仪表盘，帮你优化支出。",
  },
  {
    icon: Shield,
    title: "质量保障",
    description:
      "实时监控模型延迟和吞吐。质量不达标？自动赔付。让 AI 调用更安心。",
  },
  {
    icon: Brain,
    title: "智能路由",
    description:
      "根据 Prompt 类型自动选择最优模型，在质量和成本之间找到最佳平衡点。",
  },
  {
    icon: Zap,
    title: "极致性能",
    description:
      "Go 语言构建的高性能网关，< 50ms 额外延迟。支持 SSE 流式输出，原生体验。",
  },
];

const models = [
  "OpenAI",
  "Claude",
  "Gemini",
  "DeepSeek",
  "Qwen",
  "Mistral",
  "文心一言",
  "GLM",
  "Moonshot",
];

export function HomePage() {
  const featuresRef = useReveal();

  return (
    <>
      {/* Hero */}
      <section className="bg-glow relative flex flex-col items-center px-4 pb-24 pt-28 text-center md:pt-36 lg:pt-40">
        <h1 className="animate-fade-in-up text-gradient max-w-4xl text-4xl font-bold tracking-tighter md:text-6xl lg:text-7xl">
          Command AI with Clarity
          <br />
          <span className="text-muted-foreground">One API, All Models</span>
        </h1>
        <p className="animate-fade-in-up-delay-1 mt-6 max-w-2xl text-lg text-muted-foreground">
          统一 API 访问所有主流大模型。智能路由、透明计费、自动容灾、质量保障。
          <br />
          为开发者和企业构建的企业级 LLM 网关。
        </p>
        <div className="animate-fade-in-up-delay-2 mt-10 flex gap-4">
          <Link to="/register">
            <Button size="lg" className="h-12 bg-white px-8 text-base text-black hover:bg-neutral-200">
              免费开始
            </Button>
          </Link>
          <Link to="/docs">
            <Button variant="outline" size="lg" className="h-12 border-white/10 px-8 text-base text-foreground hover:bg-white/5">
              查看文档
            </Button>
          </Link>
        </div>

        {/* Code example */}
        <div className="animate-fade-in-up-delay-3 mt-14 w-full max-w-2xl overflow-hidden rounded-xl border border-white/10 bg-[oklch(0.06_0_0)] text-left">
          <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3">
            <div className="h-3 w-3 rounded-full bg-red-500/80" />
            <div className="h-3 w-3 rounded-full bg-yellow-500/80" />
            <div className="h-3 w-3 rounded-full bg-green-500/80" />
            <span className="ml-2 text-xs text-muted-foreground">
              curl — 就这么简单
            </span>
          </div>
          <pre className="overflow-x-auto p-4 text-sm leading-relaxed text-neutral-400">
            <code>{`curl https://api.ruidong.ai/v1/chat/completions \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "deepseek/deepseek-chat",
    "messages": [{"role": "user", "content": "Hello!"}],
    "stream": true
  }'`}</code>
          </pre>
        </div>
      </section>

      {/* Model wall */}
      <section className="border-y border-white/[0.06] py-12">
        <div className="mx-auto max-w-6xl px-4">
          <p className="text-center text-sm font-medium text-muted-foreground">
            支持所有主流大模型
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
            {models.map((model) => (
              <span
                key={model}
                className="rounded-full border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-neutral-300"
              >
                {model}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section className="py-24 lg:py-32">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="text-gradient text-center text-3xl font-bold tracking-tight md:text-4xl">
            为什么选择睿动？
          </h2>
          <p className="mt-4 text-center text-muted-foreground">
            为开发者和企业构建的下一代 AI 基础设施
          </p>
          <div ref={featuresRef} className="mt-14 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {features.map((feature, i) => (
              <div
                key={feature.title}
                className={`reveal delay-${(i % 3) * 100 + 100} card-glow rounded-xl bg-card p-6`}
              >
                <feature.icon className="h-8 w-8 text-foreground" />
                <h3 className="mt-4 text-lg font-semibold text-foreground">{feature.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {feature.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-glow bg-glow-bottom relative border-t border-white/[0.06] py-24 text-center">
        <h2 className="text-gradient text-3xl font-bold md:text-4xl">
          开始使用睿动
        </h2>
        <p className="mt-4 text-muted-foreground">
          注册即可获得免费额度，几分钟内接入所有主流大模型。
        </p>
        <div className="mt-8 flex justify-center gap-4">
          <Link to="/register">
            <Button
              size="lg"
              className="h-12 bg-white px-8 text-base text-black hover:bg-neutral-200"
            >
              免费注册
            </Button>
          </Link>
          <Link to="/chat">
            <Button
              variant="outline"
              size="lg"
              className="h-12 border-white/10 px-8 text-base text-foreground hover:bg-white/5"
            >
              在线体验 Chat
            </Button>
          </Link>
        </div>
      </section>
    </>
  );
}
