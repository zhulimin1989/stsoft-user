import { useState, useMemo } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useReveal } from "@/hooks/use-reveal";

interface Model {
  id: string;
  name: string;
  provider: string;
  description: string;
  inputPrice: number;
  outputPrice: number;
  tags: string[];
  status: "available" | "coming-soon";
}

const models: Model[] = [
  {
    id: "gpt-4o",
    name: "GPT-4o",
    provider: "OpenAI",
    description:
      "OpenAI 最新旗舰多模态模型，支持文本、图像输入，速度快、成本低。",
    inputPrice: 2.5,
    outputPrice: 10,
    tags: ["chat", "vision", "code"],
    status: "available",
  },
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    provider: "Anthropic",
    description:
      "Anthropic 高性能模型，擅长长文本理解、代码生成和复杂推理任务。",
    inputPrice: 3,
    outputPrice: 15,
    tags: ["chat", "code"],
    status: "available",
  },
  {
    id: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    provider: "Google",
    description:
      "Google 最新一代模型，百万级上下文窗口，强大的多模态与推理能力。",
    inputPrice: 1.25,
    outputPrice: 10,
    tags: ["chat", "vision", "code"],
    status: "available",
  },
  {
    id: "deepseek-v3",
    name: "DeepSeek V3",
    provider: "DeepSeek",
    description:
      "国产高性价比模型，MoE 架构，在代码和数学任务上表现优异。",
    inputPrice: 0.27,
    outputPrice: 1.1,
    tags: ["chat", "code"],
    status: "available",
  },
  {
    id: "deepseek-r1",
    name: "DeepSeek-R1",
    provider: "DeepSeek",
    description:
      "DeepSeek 推理模型，通过深度思考链提升复杂问题求解能力。",
    inputPrice: 0.55,
    outputPrice: 2.19,
    tags: ["chat", "code"],
    status: "available",
  },
  {
    id: "qwen-max",
    name: "Qwen Max",
    provider: "阿里云",
    description:
      "通义千问旗舰模型，中文理解能力出色，支持长上下文对话。",
    inputPrice: 1.6,
    outputPrice: 6.4,
    tags: ["chat", "code"],
    status: "available",
  },
  {
    id: "mistral-large",
    name: "Mistral Large",
    provider: "Mistral",
    description:
      "Mistral 旗舰模型，多语言支持出色，适合企业级应用场景。",
    inputPrice: 2,
    outputPrice: 6,
    tags: ["chat", "code"],
    status: "available",
  },
  {
    id: "glm-4",
    name: "GLM-4",
    provider: "智谱 AI",
    description:
      "智谱最新一代基座模型，中英双语，支持 128K 上下文窗口。",
    inputPrice: 1,
    outputPrice: 4,
    tags: ["chat", "code"],
    status: "available",
  },
  {
    id: "ernie-4.0",
    name: "文心 4.0",
    provider: "百度",
    description:
      "百度文心大模型旗舰版，深度优化中文场景，理解与生成俱佳。",
    inputPrice: 2,
    outputPrice: 8,
    tags: ["chat"],
    status: "available",
  },
  {
    id: "moonshot-v1",
    name: "Moonshot-v1",
    provider: "Moonshot",
    description:
      "月之暗面旗舰模型，超长上下文窗口，擅长文档分析和信息提取。",
    inputPrice: 1,
    outputPrice: 4,
    tags: ["chat"],
    status: "available",
  },
];

const allProviders = Array.from(new Set(models.map((m) => m.provider)));

const tagLabel: Record<string, string> = {
  chat: "Chat",
  code: "Code",
  vision: "Vision",
};

export function ModelsPage() {
  const [search, setSearch] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const gridRef = useReveal();

  const filtered = useMemo(() => {
    return models.filter((m) => {
      const matchSearch =
        !search ||
        m.name.toLowerCase().includes(search.toLowerCase()) ||
        m.provider.toLowerCase().includes(search.toLowerCase()) ||
        m.description.includes(search);
      const matchProvider =
        !selectedProvider || m.provider === selectedProvider;
      return matchSearch && matchProvider;
    });
  }, [search, selectedProvider]);

  return (
    <section className="mx-auto max-w-6xl px-4 py-24 lg:py-32">
      {/* Header */}
      <div className="text-center">
        <h1 className="text-gradient text-4xl font-bold tracking-tight md:text-5xl">
          模型市场
        </h1>
        <p className="mt-4 text-muted-foreground">
          一个 API 接入所有主流大模型，按需使用，透明定价。
        </p>
      </div>

      {/* Search & Filter */}
      <div className="mt-10 flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="搜索模型名称或供应商..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-10 w-full rounded-lg border border-white/10 bg-white/5 pl-10 pr-4 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-white/20"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={selectedProvider === null ? "default" : "outline"}
            size="sm"
            className={selectedProvider === null ? "bg-white text-black hover:bg-neutral-200" : "border-white/10 text-muted-foreground hover:bg-white/5 hover:text-foreground"}
            onClick={() => setSelectedProvider(null)}
          >
            全部
          </Button>
          {allProviders.map((provider) => (
            <Button
              key={provider}
              variant={selectedProvider === provider ? "default" : "outline"}
              size="sm"
              className={selectedProvider === provider ? "bg-white text-black hover:bg-neutral-200" : "border-white/10 text-muted-foreground hover:bg-white/5 hover:text-foreground"}
              onClick={() => setSelectedProvider(provider)}
            >
              {provider}
            </Button>
          ))}
        </div>
      </div>

      {/* Model Grid */}
      <div ref={gridRef} className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.map((model, i) => (
          <div
            key={model.id}
            className={`reveal delay-${(i % 3) * 100 + 100} card-glow flex flex-col rounded-xl bg-card p-6`}
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-lg font-semibold text-foreground">{model.name}</h3>
                <p className="text-sm text-muted-foreground">{model.provider}</p>
              </div>
              {model.status === "available" ? (
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-400">
                  可用
                </span>
              ) : (
                <span className="rounded-full bg-white/5 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  即将上线
                </span>
              )}
            </div>
            <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">
              {model.description}
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {model.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border border-white/10 px-2 py-0.5 text-xs text-neutral-400"
                >
                  {tagLabel[tag] ?? tag}
                </span>
              ))}
            </div>
            <div className="mt-4 border-t border-white/[0.06] pt-4">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Input</span>
                <span className="font-medium text-foreground">
                  ${model.inputPrice} / 1M tokens
                </span>
              </div>
              <div className="mt-1 flex justify-between text-sm">
                <span className="text-muted-foreground">Output</span>
                <span className="font-medium text-foreground">
                  ${model.outputPrice} / 1M tokens
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {filtered.length === 0 && (
        <p className="mt-12 text-center text-muted-foreground">
          没有找到匹配的模型。
        </p>
      )}
    </section>
  );
}
