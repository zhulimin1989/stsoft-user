import { useEffect, useMemo, useState, type ElementType, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Headphones,
  Image as ImageIcon,
  Mic,
  Tags,
  Video,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api-client";
import { formatCurrencyDetail, getPlatformCurrency } from "@/lib/format";
import { resolveCurrentPaygProduct } from "@/lib/product-context";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "../components/provider-logo";
import { useModels } from "../hooks/use-models";
import {
  fromCatalog,
  type ModelCatalogItem,
  type UnifiedModel,
} from "../types";

type ModalityKey = "text" | "image" | "file" | "audio" | "video" | "embedding";

const PROVIDER_LABEL: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  zhipu: "智谱",
  minimax: "MiniMax",
  moonshot: "月之暗面",
  deepseek: "DeepSeek",
  alibaba: "通义",
  qwen: "通义",
  bytedance: "豆包",
  tencent: "腾讯",
  baidu: "百度",
};

const MODALITIES: Array<{ key: ModalityKey; label: string; icon: ElementType }> = [
  { key: "text", label: "文本", icon: FileText },
  { key: "image", label: "图片", icon: ImageIcon },
  { key: "file", label: "文件", icon: Code2 },
  { key: "audio", label: "音频", icon: Headphones },
  { key: "video", label: "视频", icon: Video },
  { key: "embedding", label: "向量", icon: Mic },
];

function providerLabel(provider: string | null | undefined) {
  if (!provider) return "其他";
  return PROVIDER_LABEL[provider] ?? provider;
}

function modelTitle(model: UnifiedModel) {
  if (model.displayName !== model.modelName) return model.displayName;
  const parts = model.modelName.split("/");
  return parts[parts.length - 1] || model.modelName;
}

function trimNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatContext(value: number | null) {
  if (!value) return "-";
  if (value >= 1_000_000) return `${trimNumber(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trimNumber(value / 1_000)}K`;
  return value.toLocaleString();
}

function formatModelAmount(value: number) {
  return formatCurrencyDetail(value);
}

function formatPerM(amountPerM: number | null) {
  return amountPerM === null ? "-" : `${formatModelAmount(amountPerM)}/M`;
}

function modelPriceCurrencyCode() {
  return getPlatformCurrency().toUpperCase();
}

function formatDiscount(value: number | null) {
  if (value === null) return "-";
  const percent = value <= 1 ? value * 100 : value;
  return `${trimNumber(percent)}%`;
}

function normalizeModalities(items: string[]): Set<ModalityKey> {
  const result = new Set<ModalityKey>();
  for (const raw of items) {
    const value = raw.toLowerCase();
    if (value.includes("text")) result.add("text");
    if (value.includes("image") || value.includes("vision")) result.add("image");
    if (value.includes("file") || value.includes("document") || value.includes("pdf")) result.add("file");
    if (value.includes("audio") || value.includes("speech")) result.add("audio");
    if (value.includes("video")) result.add("video");
    if (value.includes("embedding") || value.includes("vector")) result.add("embedding");
  }
  return result;
}

function currentApiBase() {
  if (typeof window === "undefined") return "/api/v1";
  return `${window.location.origin}/api/v1`;
}

export default function ModelDetailPage() {
  const { modelName } = useParams<{ modelName: string }>();
  const decoded = modelName ? decodeURIComponent(modelName) : "";
  const { models, loading: listLoading } = useModels();
  const [detail, setDetail] = useState<UnifiedModel | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [copiedSlug, setCopiedSlug] = useState(false);

  useEffect(() => {
    let active = true;
    if (!decoded) return;
    (async () => {
      try {
        const product = await resolveCurrentPaygProduct();
        const productQuery = product?.id
          ? `?productId=${encodeURIComponent(product.id)}`
          : "";
        const response = await api.get<ModelCatalogItem>(
          `/v1/models/catalog/${encodeURIComponent(decoded)}${productQuery}`,
        );
        if (active) {
          setDetail(fromCatalog(response));
          setDetailLoading(false);
        }
      } catch {
        if (active) setDetailLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [decoded]);

  const model = detail ?? models.find((item) => item.modelName === decoded) ?? null;
  const loading = detailLoading && listLoading;
  const apiBase = useMemo(currentApiBase, []);

  function copySlug() {
    if (!model) return;
    navigator.clipboard.writeText(model.modelName).catch(() => {});
    setCopiedSlug(true);
    window.setTimeout(() => setCopiedSlug(false), 1600);
  }

  if (loading) {
    return (
      <div className="min-h-full bg-[#FAFAF7] p-5 md:p-8">
        <div className="h-8 w-44 animate-pulse rounded-lg bg-[#F1ECE2]" />
        <div className="mt-5 h-52 animate-pulse rounded-lg bg-[#F1ECE2]" />
        <div className="mt-4 grid gap-3 md:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="h-24 animate-pulse rounded-lg bg-[#F1ECE2]" />
          ))}
        </div>
      </div>
    );
  }

  if (!model) {
    return (
      <div className="min-h-full bg-[#FAFAF7] p-5 md:p-8">
        <BackLink />
        <div className="mt-8 rounded-lg border border-[#E7E1D7] bg-white/70 p-10 text-center">
          <p className="text-sm font-semibold text-[#0A0F1A]">模型不存在或已下线</p>
          <p className="mt-1 text-sm text-[#6B7280]">返回模型列表后可以继续搜索其他可用模型。</p>
        </div>
      </div>
    );
  }

  const description =
    model.description ||
    "通过统一 API 调用，按 input、cache read、cache write、output token 计费。详细能力以模型供应商发布信息为准。";
  const exampleCallAmount =
    (1_000 / 1_000_000) * model.inputPricePerMToken +
    (1_000 / 1_000_000) * model.outputPricePerMToken;

  return (
    <div className="min-h-full bg-[#FAFAF7] p-5 md:p-8">
      <BackLink />

      <header className="mt-4 rounded-lg border border-[#E7E1D7] bg-white/70 p-5 shadow-[0_8px_18px_rgba(14,42,71,0.035)]">
        <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div className="flex min-w-0 gap-4">
            <ProviderAvatar model={model} />
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#8B94A3]">
                {providerLabel(model.provider)}
              </p>
              <h1 className="mt-1 text-lg font-semibold leading-tight text-[#0E2A47]">
                {modelTitle(model)}
              </h1>
              <button
                type="button"
                onClick={copySlug}
                className="mt-2 inline-flex max-w-full items-center gap-1.5 font-mono text-xs text-[#8B94A3] hover:text-[#0E2A47]"
              >
                <span className="truncate">{model.modelName}</span>
                {copiedSlug ? <Check className="h-3.5 w-3.5 text-[#4A9B7F]" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
              <p className="mt-4 max-w-4xl text-sm leading-6 text-[#4B5563]">{description}</p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap gap-2">
            <button
              type="button"
              onClick={copySlug}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#E7E1D7] bg-white px-3 text-sm text-[#6B7280] transition-colors hover:border-[#0E2A47]/35 hover:text-[#0E2A47]"
            >
              <Copy className="h-4 w-4" />
              复制模型名
            </button>
          </div>
        </div>

        <div className="mt-6 grid gap-3 md:grid-cols-4">
          <MetaCell label="input" value={formatPerM(model.inputPricePerMToken)} />
          <MetaCell label="output" value={formatPerM(model.outputPricePerMToken)} />
          <MetaCell label="上下文" value={formatContext(model.contextLength)} />
          <MetaCell label="最大输出" value={formatContext(model.maxOutputTokens)} />
        </div>
      </header>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1fr_340px]">
        <section className="min-w-0 rounded-lg border border-[#E7E1D7] bg-white/70 p-4 shadow-[0_8px_18px_rgba(14,42,71,0.035)]">
          <Tabs defaultValue="pricing">
            <TabsList className="bg-[#F1ECE2]">
              <TabsTrigger value="pricing">价格</TabsTrigger>
              <TabsTrigger value="capabilities">能力</TabsTrigger>
              <TabsTrigger value="examples">接入示例</TabsTrigger>
            </TabsList>

            <TabsContent value="pricing" className="mt-5">
              <PricingTab model={model} exampleCallAmount={exampleCallAmount} />
            </TabsContent>

            <TabsContent value="capabilities" className="mt-5">
              <CapabilitiesTab model={model} />
            </TabsContent>

            <TabsContent value="examples" className="mt-5">
              <ExamplesTab modelName={model.modelName} apiBase={apiBase} />
            </TabsContent>
          </Tabs>
        </section>

        <aside className="space-y-4">
          <SidePanel title="模型能力" icon={Tags}>
            <CapabilityLine label="输入" items={model.inputModalities} />
            <CapabilityLine label="输出" items={model.outputModalities} />
          </SidePanel>

          <SidePanel title="快速估算" icon={ExternalLink}>
            <div className="space-y-3 text-sm">
              <div className="rounded-lg border border-[#E7E1D7] bg-white/60 p-3">
                <p className="text-xs text-[#8B94A3]">1K 输入 + 1K 输出</p>
                <p className="mt-1 font-mono text-lg font-semibold text-[#0A0F1A]">
                  {formatModelAmount(exampleCallAmount)}
                </p>
                {exampleCallAmount < 0.01 && (
                  <p className="mt-1 text-xs text-[#8B94A3]">金额较小时会按账单精度累计展示。</p>
                )}
              </div>
            </div>
          </SidePanel>
        </aside>
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/models" className="inline-flex items-center gap-1.5 text-sm text-[#6B7280] hover:text-[#0E2A47]">
      <ArrowLeft className="h-4 w-4" />
      返回模型列表
    </Link>
  );
}

function ProviderAvatar({ model }: { model: UnifiedModel }) {
  return (
    <ProviderLogo
      provider={model.provider}
      modelName={model.modelName}
      imageUrl={model.providerLogo}
      size={48}
    />
  );
}

function MetaCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[#E7E1D7] bg-[#FAFAF7] p-3.5">
      <p className="text-[11px] font-medium text-[#8B94A3]">{label}</p>
      <p className="mt-2 font-mono text-lg font-semibold text-[#0A0F1A]">{value}</p>
    </div>
  );
}

function SidePanel({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: ElementType;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-[#E7E1D7] bg-white/70 p-4 shadow-[0_8px_18px_rgba(14,42,71,0.035)]">
      <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-[#0A0F1A]">
        <Icon className="h-4 w-4 text-[#8B94A3]" />
        {title}
      </div>
      {children}
    </section>
  );
}

const WEEKDAY_LABELS = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

/** 高峰窗口 → 人话（如 "周一至周五 09:00–12:00、14:00–18:00"），供静态时段说明使用 */
function formatSchedule(windows: NonNullable<UnifiedModel["offPeakSchedule"]>): string {
  return windows
    .map((window) => {
      const days = [...window.days].sort((a, b) => a - b);
      const consecutive = days.length > 1 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
      const dayText = consecutive
        ? `${WEEKDAY_LABELS[days[0]]}至${WEEKDAY_LABELS[days[days.length - 1]]}`
        : days.map((d) => WEEKDAY_LABELS[d]).join("、");
      return `${dayText} ${window.start}–${window.end}`;
    })
    .join("、");
}

function PricingTab({ model, exampleCallAmount }: { model: UnifiedModel; exampleCallAmount: number }) {
  const offPeak = model.offPeakPricing;
  const hasOffPeak = Boolean(offPeak && model.offPeakSchedule);
  const rows: Array<[string, string, string, string]> = [
    ["input", formatPerM(model.inputPricePerMToken), formatPerM(offPeak?.inputPricePerMToken ?? null), "非缓存输入、上下文和系统提示词按此价格计费。"],
    ["cache read", formatPerM(model.cachedInputPrice), formatPerM(offPeak?.cachedInputPrice ?? null), "缓存命中读取的输入 token 价格。"],
    ["cache write", formatPerM(model.cacheWritePrice), formatPerM(offPeak?.cacheWritePrice ?? null), "缓存创建或写入的输入 token 价格。"],
    ["output", formatPerM(model.outputPricePerMToken), formatPerM(offPeak?.outputPricePerMToken ?? null), "模型生成内容按此价格计费。"],
    [
      "批量折扣",
      formatDiscount(model.batchDiscount),
      "",
      "展示目录中配置的批量调用折扣，实际账单以结算记录为准。",
    ],
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#0E2A47]/20 bg-[#0E2A47]/[0.035] p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#8B94A3]">费用估算 ({modelPriceCurrencyCode()})</p>
        <p className="mt-1 text-sm text-[#2A2F3A]">
          1K input + 1K output 约 <span className="font-mono font-semibold text-[#0A0F1A]">{formatModelAmount(exampleCallAmount)}</span>
          {hasOffPeak && <span className="ml-1 text-xs text-[#8B94A3]">（高峰价示例；空闲时段按空闲价计费）</span>}
          {exampleCallAmount < 0.01 && <span className="ml-1 text-xs text-[#8B94A3]">（金额较小时会累计入账）</span>}。
        </p>
      </div>

      {hasOffPeak && model.offPeakSchedule && (
        // 时段档（静态说明，不显示当前处于高峰/空闲）：me/time-based-pricing.md v13.4
        <div className="rounded-lg border border-[#C9E6D8] bg-[#EAF6F0] p-4 text-sm text-[#1F5C45]">
          <p className="font-medium">该模型支持时段差价</p>
          <p className="mt-1 text-xs leading-5">
            高峰时段：北京时间 {formatSchedule(model.offPeakSchedule)}（含起点、不含终点）；其余时间为空闲时段，按下表「空闲价」计费。
            一次请求按<span className="font-semibold">请求开始时刻</span>所处时段计价，不跨时段拆分。
          </p>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-[#E7E1D7]">
        <table className="min-w-[680px] w-full text-left text-sm">
          <thead className="bg-[#F1ECE2] text-xs text-[#8B94A3]">
            <tr>
              <th className="p-3 font-medium">计费项</th>
              <th className="p-3 font-medium">{hasOffPeak ? "高峰价" : "价格"}</th>
              {hasOffPeak && <th className="p-3 font-medium">空闲价</th>}
              <th className="p-3 font-medium">说明</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E7E1D7] bg-white">
            {rows.map(([label, price, offPeakPrice, note]) => (
              <tr key={label}>
                <td className="p-3 font-medium text-[#0A0F1A]">{label}</td>
                <td className="p-3 font-mono text-[#2A2F3A]">{price}</td>
                {hasOffPeak && <td className="p-3 font-mono text-[#2F7D5D]">{offPeakPrice || "—"}</td>}
                <td className="p-3 text-xs text-[#6B7280]">{note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CapabilitiesTab({ model }: { model: UnifiedModel }) {
  const tags = [...model.tags, ...model.supportedFeatures];

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <CapabilityCard title="输入类型" items={model.inputModalities} />
        <CapabilityCard title="输出类型" items={model.outputModalities} />
      </div>

      <section className="rounded-lg border border-[#E7E1D7] bg-white p-4">
        <p className="text-sm font-semibold text-[#0A0F1A]">标签和能力</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {tags.length === 0 ? (
            <span className="text-sm text-[#8B94A3]">暂无额外标签</span>
          ) : (
            tags.map((tag) => (
              <span key={tag} className="rounded-full bg-[#F1ECE2] px-2.5 py-1 text-xs text-[#6B7280]">
                {tag}
              </span>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

function CapabilityCard({ title, items }: { title: string; items: string[] }) {
  const normalized = normalizeModalities(items);
  return (
    <section className="rounded-lg border border-[#E7E1D7] bg-white p-4">
      <p className="text-sm font-semibold text-[#0A0F1A]">{title}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {MODALITIES.map((item) => {
          const Icon = item.icon;
          const active = normalized.has(item.key);
          return (
            <div
              key={item.key}
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-2 text-sm",
                active
                  ? "border-[#0E2A47]/30 bg-[#0E2A47]/[0.06] text-[#0E2A47]"
                  : "border-[#E7E1D7] bg-[#FAFAF7] text-[#C9CDD3]",
              )}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CapabilityLine({ label, items }: { label: string; items: string[] }) {
  const normalized = normalizeModalities(items);
  return (
    <div className="mb-3 last:mb-0">
      <p className="mb-2 text-xs text-[#8B94A3]">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {MODALITIES.map((item) => {
          const Icon = item.icon;
          const active = normalized.has(item.key);
          return (
            <span
              key={item.key}
              title={item.label}
              className={cn(
                "inline-flex h-8 w-8 items-center justify-center rounded-lg border",
                active
                  ? "border-[#0E2A47]/30 bg-[#0E2A47]/[0.06] text-[#0E2A47]"
                  : "border-[#E7E1D7] text-[#C9CDD3]",
              )}
            >
              <Icon className="h-4 w-4" />
            </span>
          );
        })}
      </div>
    </div>
  );
}

function ExamplesTab({ modelName, apiBase }: { modelName: string; apiBase: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const samples = {
    curl: `curl ${apiBase}/chat/completions \\
  -H "Authorization: Bearer $REALTOKEN_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${modelName}","messages":[{"role":"user","content":"你好"}]}'`,
    python: `from openai import OpenAI

client = OpenAI(
    api_key="$REALTOKEN_API_KEY",
    base_url="${apiBase}",
)

response = client.chat.completions.create(
    model="${modelName}",
    messages=[{"role": "user", "content": "你好"}],
)

print(response.choices[0].message.content)`,
    node: `import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.REALTOKEN_API_KEY,
  baseURL: "${apiBase}",
});

const response = await client.chat.completions.create({
  model: "${modelName}",
  messages: [{ role: "user", content: "你好" }],
});

console.log(response.choices[0].message.content);`,
  };

  function copySample(key: keyof typeof samples) {
    navigator.clipboard.writeText(samples[key]).catch(() => {});
    setCopied(key);
    window.setTimeout(() => setCopied(null), 1600);
  }

  return (
    <Tabs defaultValue="curl">
      <TabsList className="bg-[#F1ECE2]">
        <TabsTrigger value="curl">cURL</TabsTrigger>
        <TabsTrigger value="python">Python</TabsTrigger>
        <TabsTrigger value="node">Node.js</TabsTrigger>
      </TabsList>
      {(Object.keys(samples) as Array<keyof typeof samples>).map((key) => (
        <TabsContent key={key} value={key} className="mt-4">
          <div className="overflow-hidden rounded-lg border border-[#E7E1D7] bg-[#0A0F1A]">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-2">
              <span className="text-xs font-medium uppercase tracking-wide text-white/55">{key}</span>
              <button
                type="button"
                onClick={() => copySample(key)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-white/65 transition-colors hover:bg-white/10 hover:text-white"
              >
                {copied === key ? <Check className="h-3.5 w-3.5 text-[#6EE7B7]" /> : <Copy className="h-3.5 w-3.5" />}
                复制
              </button>
            </div>
            <pre className="overflow-auto p-4 font-mono text-[12px] leading-6 text-[#E5E7EB]">
              {samples[key]}
            </pre>
          </div>
        </TabsContent>
      ))}
    </Tabs>
  );
}
