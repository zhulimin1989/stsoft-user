import {
  useMemo,
  useState,
  type CSSProperties,
  type ElementType,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { applyBrand } from "@/features/auth/auth-config";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  Copy,
  GitCompare,
  Grid2X2,
  Headphones,
  Image as ImageIcon,
  LayoutGrid,
  FileText,
  Rows3,
  Search,
  SearchX,
  Type,
  Video,
  X,
} from "lucide-react";
import { ProviderLogo } from "../components/provider-logo";
import { useModels } from "../hooks/use-models";
import { formatCurrencyDetail, getPlatformCurrency } from "@/lib/format";
import type { UnifiedModel } from "../types";

type Lang = "en" | "zh";
type SortKey = "newest" | "tokens" | "context" | "price-low";
type ViewMode = "list" | "grid";
type ModalityKey = "text" | "image" | "file" | "audio" | "video" | "embedding";
type ModalityDefinition = {
  id: ModalityKey;
  label: string;
  Icon: ElementType;
  aliases: string[];
};

const PROVIDER_LABEL: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  zhipu: "Z.ai",
  minimax: "MiniMax",
  moonshot: "Moonshot",
  deepseek: "DeepSeek",
  alibaba: "Qwen",
  qwen: "Qwen",
  bytedance: "Doubao",
  tencent: "Tencent",
  baidu: "Baidu",
  mistral: "Mistral",
  meta: "Meta",
};

const MODALITIES: ModalityDefinition[] = [
  { id: "text", label: "Text", Icon: Type, aliases: ["text", "chat"] },
  { id: "image", label: "Image", Icon: ImageIcon, aliases: ["image", "vision"] },
  { id: "file", label: "File", Icon: FileText, aliases: ["file", "document", "pdf"] },
  { id: "audio", label: "Audio", Icon: Headphones, aliases: ["audio", "speech", "voice"] },
  { id: "video", label: "Video", Icon: Video, aliases: ["video"] },
  { id: "embedding", label: "Embedding", Icon: Grid2X2, aliases: ["embedding", "embed", "vector"] },
];
const INPUT_OPTIONS = MODALITIES;

const CONTEXT_MIN = 0;
const CONTEXT_MAX = 2_000_000;

const UI_TEXT: Record<Lang, {
  cacheRead: string;
  cacheWrite: string;
  freePrice: string;
  descFallback: string;
}> = {
  en: {
    cacheRead: "Cache read",
    cacheWrite: "Cache write",
    freePrice: "Free for now",
    descFallback: "Available through the Raytone unified API.",
  },
  zh: {
    cacheRead: "缓存读",
    cacheWrite: "缓存写",
    freePrice: "限时免费",
    descFallback: "可通过 {{brand}} 统一 API 调用。",
  },
};

const FEATURE_LABELS: Record<string, Record<Lang, string>> = {
  reasoning: { en: "reasoning", zh: "推理" },
  thinking: { en: "reasoning", zh: "推理" },
  "思考": { en: "reasoning", zh: "推理" },
  "推理": { en: "reasoning", zh: "推理" },
  "推理/思考": { en: "reasoning", zh: "推理/思考" },
  "function_call": { en: "tool/function calling", zh: "工具/函数调用" },
  "function-calling": { en: "tool/function calling", zh: "工具/函数调用" },
  "function calling": { en: "tool/function calling", zh: "工具/函数调用" },
  "函数调用": { en: "tool/function calling", zh: "工具/函数调用" },
  "工具调用": { en: "tool/function calling", zh: "工具/函数调用" },
  streaming: { en: "streaming", zh: "流式输出" },
  "流式输出": { en: "streaming", zh: "流式输出" },
  "上下文缓存": { en: "context caching", zh: "上下文缓存" },
  "context_cache": { en: "context caching", zh: "上下文缓存" },
  caching: { en: "context caching", zh: "上下文缓存" },
  "long_context": { en: "long context", zh: "长上下文" },
  longcontext: { en: "long context", zh: "长上下文" },
  "长上下文": { en: "long context", zh: "长上下文" },
  coding: { en: "coding", zh: "编码" },
  "编码": { en: "coding", zh: "编码" },
  fast: { en: "fast responses", zh: "快速" },
  "快速": { en: "fast responses", zh: "快速" },
  vision: { en: "vision", zh: "视觉" },
  image: { en: "vision", zh: "视觉" },
  "视觉": { en: "vision", zh: "视觉" },
  multimodal: { en: "multimodal input", zh: "多模态" },
  "多模态": { en: "multimodal input", zh: "多模态" },
};

function providerLabel(provider: string | null | undefined) {
  if (!provider) return "Other";
  if (provider === "other") return "Other";
  return PROVIDER_LABEL[provider] ?? provider;
}

function formatTokens(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "Live";
  if (n >= 1_000_000_000) return `${trimNumber(n / 1_000_000_000)}B`;
  if (n >= 1_000_000) return `${trimNumber(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trimNumber(n / 1_000)}K`;
  return String(n);
}

function formatContext(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "All";
  if (n >= 1_000_000) return `${trimNumber(n / 1_000_000)}M`;
  if (n >= 1_000) return `${trimNumber(n / 1_000)}K`;
  return String(n);
}

function trimNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatPrice(value: number | null | undefined, lang: Lang = "en") {
  if (value == null || !Number.isFinite(value)) return "-";
  if (value === 0) return UI_TEXT[lang].freePrice;
  return formatCurrencyDetail(value);
}

function modelPriceCurrencyCode() {
  return getPlatformCurrency().toUpperCase();
}

function isFreePrice(value: number | null | undefined) {
  return value === 0;
}

function isLowerPrice(value: number | null | undefined, baseValue: number | null | undefined) {
  if (value == null || baseValue == null) return false;
  if (!Number.isFinite(value) || !Number.isFinite(baseValue)) return false;
  return value < baseValue - 0.00000001;
}

function normalizeModalities(items: string[]): Set<ModalityKey> {
  const result = new Set<ModalityKey>();
  for (const raw of items) {
    const value = raw.toLowerCase();
    for (const modality of MODALITIES) {
      if (modality.aliases.some((alias) => value.includes(alias))) {
        result.add(modality.id);
      }
    }
  }
  if (result.size === 0) result.add("text");
  return result;
}

function isKnownModality(raw: string) {
  const value = raw.toLowerCase();
  return MODALITIES.some((modality) => modality.aliases.some((alias) => value.includes(alias)));
}

function formatRawModality(raw: string) {
  return raw
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function extraModalities(items: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const label = formatRawModality(raw);
    if (!label || isKnownModality(raw)) continue;
    const key = label.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(label);
    }
  }
  return result;
}

function modalitySummary(items: string[]) {
  const active = normalizeModalities(items);
  const extras = extraModalities(items);
  return [
    ...MODALITIES.filter((item) => active.has(item.id)).map((item) => item.label),
    ...extras,
  ].join(", ");
}

function hasCjk(value: string) {
  return /[\u3400-\u9fff]/.test(value);
}

function readLocalizedDescription(raw: string | null | undefined, lang: Lang) {
  const value = raw?.trim();
  if (!value) return null;
  if (value.startsWith("{")) {
    try {
      const parsed = JSON.parse(value) as Partial<Record<Lang, unknown>>;
      const localized = parsed[lang];
      if (typeof localized === "string" && localized.trim()) return localized.trim();
    } catch {
      // Plain text descriptions are valid; fall through to using the raw value.
    }
  }
  return value;
}

function formatFeatureLabel(raw: string, lang: Lang) {
  const key = raw.trim();
  if (!key) return null;
  const normalized = key.toLowerCase().replace(/\s+/g, "_");
  const label = FEATURE_LABELS[key] ?? FEATURE_LABELS[normalized] ?? FEATURE_LABELS[key.toLowerCase()];
  if (label) return label[lang];
  if (lang === "en" && hasCjk(key)) return null;
  return formatRawModality(key);
}

function uniqueFeatureLabels(items: string[], lang: Lang) {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const item of items) {
    const label = formatFeatureLabel(item, lang);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
  }
  return labels;
}

function englishModelIntro(model: UnifiedModel) {
  const name = modelName(model);
  const provider = providerLabel(model.provider);
  const normalized = `${model.modelName} ${model.displayName}`.toLowerCase();

  if (normalized.includes("glm")) {
    return `${name} is a Zhipu model designed for complex reasoning, agent workflows, and tool use.`;
  }
  if (normalized.includes("claude")) {
    if (normalized.includes("haiku")) return `${name} is an Anthropic model optimized for fast, cost-efficient Claude workflows.`;
    if (normalized.includes("opus")) return `${name} is an Anthropic model for advanced reasoning, coding, and long-running agent tasks.`;
    if (normalized.includes("sonnet")) return `${name} is an Anthropic model balanced for coding, agent workflows, and production reasoning.`;
    return `${name} is an Anthropic Claude model available through Raytone.`;
  }
  if (normalized.includes("deepseek")) {
    return `${name} is a DeepSeek model for coding, reasoning, and text generation workloads.`;
  }
  if (normalized.includes("gpt") || normalized.match(/\bo[1345]/)) {
    return `${name} is an OpenAI model available through Raytone's unified API.`;
  }
  if (normalized.includes("gemini")) {
    return `${name} is a Google Gemini model for multimodal and long-context workloads.`;
  }
  if (normalized.includes("qwen")) {
    return `${name} is a Qwen model for multilingual reasoning, coding, and general text generation.`;
  }
  if (normalized.includes("kimi") || normalized.includes("moonshot")) {
    return `${name} is a Moonshot model for long-context chat, document analysis, and coding workflows.`;
  }
  return `${name} is a ${provider} model available through Raytone's unified API.`;
}

function modelDescription(model: UnifiedModel, lang: Lang) {
  const localized = readLocalizedDescription(model.description, lang);
  if (lang === "zh") return localized || applyBrand(UI_TEXT.zh.descFallback);
  if (localized && !hasCjk(localized)) return localized;

  const details: string[] = [];
  const inputTypes = modalitySummary(model.inputModalities);
  const outputTypes = modalitySummary(model.outputModalities);
  if (inputTypes && outputTypes) details.push(`Supports ${inputTypes} to ${outputTypes}.`);
  if (model.contextLength) details.push(`Context window: ${formatTokens(model.contextLength)} tokens.`);
  if (model.maxOutputTokens) details.push(`Max output: ${formatTokens(model.maxOutputTokens)} tokens.`);

  const features = uniqueFeatureLabels([...model.tags, ...model.supportedFeatures], "en");
  if (features.length) details.push(`Capabilities include ${features.join(", ")}.`);

  return [englishModelIntro(model), ...details].join(" ");
}

function hasEveryModality(items: string[], filters: ModalityKey[]) {
  if (filters.length === 0) return true;
  const normalized = normalizeModalities(items);
  return filters.every((filter) => normalized.has(filter));
}

function modelSearchText(model: UnifiedModel) {
  return [
    model.modelName,
    model.displayName,
    model.provider,
    model.description,
    ...model.inputModalities,
    ...model.outputModalities,
    ...model.tags,
    ...model.supportedFeatures,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function modelName(model: UnifiedModel) {
  if (model.displayName && model.displayName !== model.modelName) return model.displayName;
  const parts = model.modelName.split("/");
  return parts[parts.length - 1] || model.modelName;
}

function Checkbox({
  checked,
  onChange,
  label,
  icon,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`api-check ${checked ? "is-on" : ""}`}
      onClick={onChange}
      aria-pressed={checked}
    >
      <span className="api-check-box" aria-hidden>
        {checked ? <span className="api-check-mark" /> : null}
      </span>
      {icon ? <span className="api-check-icon">{icon}</span> : null}
      <span className="api-check-label">{label}</span>
    </button>
  );
}

function RangeSlider({
  min,
  max,
  step,
  value,
  onChange,
  format,
}: {
  min: number;
  max: number;
  step: number;
  value: [number, number];
  onChange: (value: [number, number]) => void;
  format: (value: number) => string;
}) {
  const [lo, hi] = value;
  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  return (
    <div className="api-range">
      <div className="api-range-track">
        <div
          className="api-range-fill"
          style={{ left: `${pct(lo)}%`, right: `${100 - pct(hi)}%` }}
        />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={lo}
          onChange={(event) => onChange([Math.min(Number(event.target.value), hi - step), hi])}
          className="api-range-input api-range-input-lo"
          aria-label="Minimum"
        />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={hi}
          onChange={(event) => onChange([lo, Math.max(Number(event.target.value), lo + step)])}
          className="api-range-input api-range-input-hi"
          aria-label="Maximum"
        />
      </div>
      <div className="api-range-values">
        <span>{format(lo)}</span>
        <span>{format(hi)}</span>
      </div>
    </div>
  );
}

function FilterSection({
  id,
  label,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  open: boolean;
  onToggle: (id: string) => void;
  children: React.ReactNode;
}) {
  return (
    <section className={`api-filter ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="api-filter-trigger"
        onClick={() => onToggle(id)}
        aria-expanded={open}
      >
        <span className="api-filter-label">{label}</span>
        <ChevronDown size={14} strokeWidth={1.8} className="api-filter-chevron" />
      </button>
      <div className="api-filter-body">{children}</div>
    </section>
  );
}

function EmptyState({
  title,
  text,
  action,
  onClear,
}: {
  title: string;
  text: string;
  action: string;
  onClear: () => void;
}) {
  return (
    <div className="api-empty-stage">
      <div className="api-empty">
        <div className="api-empty-icon" aria-hidden>
          <SearchX size={28} strokeWidth={1.6} />
        </div>
        <h3 className="api-empty-title">{title}</h3>
        <p className="api-empty-text">{text}</p>
        <button type="button" className="api-empty-action" onClick={onClear}>
          {action}
        </button>
      </div>
    </div>
  );
}

function ModalityRow({ label, items }: { label: string; items: string[] }) {
  const active = normalizeModalities(items);
  const extras = extraModalities(items);
  const supportedLabels = [
    ...MODALITIES.filter((item) => active.has(item.id)).map((item) => item.label),
    ...extras,
  ];

  return (
    <div className="api-model-modality-row" aria-label={`${label}: ${supportedLabels.join(", ")}`}>
      <span className="api-model-modality-label">{label}</span>
      <span className="api-model-modality-icons" aria-hidden>
        {MODALITIES.map(({ id, label: modalityLabel, Icon }) => {
          const enabled = active.has(id);
          return (
            <span
              key={id}
              className={`api-model-modality-icon ${enabled ? "is-on" : ""}`}
              title={`${modalityLabel}${enabled ? " supported" : " not supported"}`}
            >
              <Icon size={12} strokeWidth={1.9} />
            </span>
          );
        })}
        {extras.map((extra) => (
          <span key={extra} className="api-model-modality-extra" title={extra}>
            {extra}
          </span>
        ))}
      </span>
    </div>
  );
}

function PricingCell({
  label,
  value,
  baseValue,
  lang,
}: {
  label: string;
  value: number | null | undefined;
  baseValue?: number | null | undefined;
  lang: Lang;
}) {
  const hasLowerPrice = isLowerPrice(value, baseValue);
  return (
    <span className={`api-pricing-cell ${hasLowerPrice ? "has-lower-price" : ""}`}>
      <span className="api-pricing-label">{label}</span>
      <span className="api-pricing-values">
        <span className={`api-pricing-current ${isFreePrice(value) ? "is-free" : ""}`}>
          {formatPrice(value, lang)}
        </span>
        {hasLowerPrice && (
          <span className="api-pricing-original">{formatPrice(baseValue, lang)}</span>
        )}
      </span>
    </span>
  );
}

function CompareValue({
  children,
  muted,
}: {
  children: React.ReactNode;
  muted?: boolean;
}) {
  return <span className={`api-compare-value ${muted ? "api-compare-muted" : ""}`}>{children}</span>;
}

function ComparePanel({
  models,
  lang,
  onClose,
  onRemove,
  onClear,
}: {
  models: UnifiedModel[];
  lang: Lang;
  onClose: () => void;
  onRemove: (model: UnifiedModel) => void;
  onClear: () => void;
}) {
  const ui = UI_TEXT[lang];
  const style = { "--cmp-cols": Math.max(models.length, 1) } as CSSProperties;
  const rows: Array<{
    key: string;
    label: string;
    className?: string;
    render: (model: UnifiedModel) => React.ReactNode;
  }> = [
    { key: "context", label: "Context", render: (model) => `${formatTokens(model.contextLength ?? 0)} context` },
    { key: "input", label: "Input", render: (model) => formatPrice(model.inputPricePerMToken, lang) },
    { key: "output", label: "Output", render: (model) => formatPrice(model.outputPricePerMToken, lang) },
    { key: "cacheRead", label: ui.cacheRead, render: (model) => formatPrice(model.cachedInputPrice, lang) },
    { key: "cacheWrite", label: ui.cacheWrite, render: (model) => formatPrice(model.cacheWritePrice, lang) },
    { key: "inputTypes", label: "Input types", render: (model) => modalitySummary(model.inputModalities) },
    { key: "outputTypes", label: "Output types", render: (model) => modalitySummary(model.outputModalities) },
    {
      key: "desc",
      label: "Summary",
      className: "api-compare-row-desc",
      render: (model) => (
        <p className="api-compare-desc">
          {modelDescription(model, lang)}
        </p>
      ),
    },
  ];

  return (
    <aside className="api-compare-panel" aria-label="Model comparison panel">
      <div className="api-compare-panel-inner">
        <header className="api-compare-head">
          <div className="api-compare-head-titles">
            <span className="api-compare-eyebrow">Compare</span>
            <h2 className="api-compare-title">Model matrix</h2>
          </div>
          <button type="button" className="api-compare-close" onClick={onClose} aria-label="Close compare panel">
            <X size={17} strokeWidth={1.9} />
          </button>
        </header>
        <div className="api-compare-sub">
          <span>
            <strong>{models.length}</strong>
            selected
          </span>
          <button type="button" className="api-compare-sub-clear" onClick={onClear}>
            Clear all
          </button>
        </div>
        <div className="api-compare-scroller">
          <div className="api-compare-grid" style={style}>
            <div className="api-compare-row api-compare-row-head">
              <div className="api-compare-attr">Model</div>
              {models.map((model) => (
                <div key={model.modelName} className="api-compare-col-head">
                  <span className="api-compare-col-provider">
                    <ProviderLogo
                      provider={model.provider}
                      modelName={model.modelName}
                      imageUrl={model.providerLogo}
                      size={16}
                    />
                    {providerLabel(model.provider)}
                  </span>
                  <span className="api-compare-col-name">{modelName(model)}</span>
                  <button
                    type="button"
                    className="api-compare-col-remove"
                    onClick={() => onRemove(model)}
                    aria-label={`Remove ${model.modelName}`}
                  >
                    <X size={13} strokeWidth={2} />
                  </button>
                </div>
              ))}
            </div>
            {rows.map((row) => (
              <div key={row.key} className={`api-compare-row ${row.className ?? ""}`}>
                <div className="api-compare-attr">{row.label}</div>
                {models.map((model) => {
                  const value = row.render(model);
                  return (
                    <div key={`${row.key}-${model.modelName}`} className="api-compare-cell">
                      {typeof value === "string" ? <CompareValue muted={value === "-"}>{value}</CompareValue> : value}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </aside>
  );
}

function ModelCard({
  model,
  lang,
  copied,
  compareMode,
  selected,
  onCopy,
  onToggleCompare,
}: {
  model: UnifiedModel;
  lang: Lang;
  copied: boolean;
  compareMode: boolean;
  selected: boolean;
  onCopy: (model: UnifiedModel) => void;
  onToggleCompare: (model: UnifiedModel) => void;
}) {
  const handleCardClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!compareMode) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, [role='tooltip']")) return;
    onToggleCompare(model);
  };
  const contextLabel = model.contextLength ? `${formatTokens(model.contextLength)} context` : null;
  const ui = UI_TEXT[lang];

  return (
    <article
      className={`api-model ${compareMode ? "is-compare-mode" : ""} ${selected ? "is-selected" : ""}`}
      onClick={handleCardClick}
      role={compareMode ? "button" : undefined}
      aria-pressed={compareMode ? selected : undefined}
    >
      <div className="api-model-content">
        <header className="api-model-head">
          <div className="api-model-title">
            {compareMode && (
              <button
                type="button"
                className={`api-compare-check ${selected ? "is-on" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleCompare(model);
                }}
                aria-label={selected ? "Remove from compare" : "Add to compare"}
              >
                {selected && <Check size={12} strokeWidth={2.6} />}
              </button>
            )}
            <span className="api-model-provider-icon">
              <ProviderLogo
                provider={model.provider}
                modelName={model.modelName}
                imageUrl={model.providerLogo}
                size={22}
              />
            </span>
            <h3 className="api-model-name" title={`${providerLabel(model.provider)}: ${model.modelName}`}>
              <span className="api-model-name-text">
                {providerLabel(model.provider)}: {modelName(model)}
              </span>
              {contextLabel && (
                <span className="api-model-context-inline" title="Context window">
                  {contextLabel}
                </span>
              )}
              <button
                type="button"
                className={`api-copy-btn ${copied ? "is-copied" : ""}`}
                onClick={() => onCopy(model)}
                aria-label={copied ? "Copied" : "Copy model name"}
                title={copied ? "Copied" : "Copy model name"}
              >
                {copied ? <Check size={12} strokeWidth={2.4} /> : <Copy size={12} strokeWidth={1.8} />}
              </button>
            </h3>
          </div>
        </header>

        <div className="api-model-details">
          <div className="api-model-modalities">
            <ModalityRow label="Input" items={model.inputModalities} />
            <ModalityRow label="Output" items={model.outputModalities} />
          </div>
        </div>

        <p className="api-model-desc">
          {modelDescription(model, lang)}
        </p>
      </div>

      <aside className="api-model-price-panel">
        <div className="api-price-panel-label">Price / 1M tokens ({modelPriceCurrencyCode()})</div>
        <div className="api-model-pricing" aria-label="Model pricing per million tokens">
          <PricingCell
            label="Input"
            value={model.inputPricePerMToken}
            baseValue={model.basePricing.inputPricePerMToken}
            lang={lang}
          />
          <PricingCell
            label="Output"
            value={model.outputPricePerMToken}
            baseValue={model.basePricing.outputPricePerMToken}
            lang={lang}
          />
          <PricingCell
            label={ui.cacheRead}
            value={model.cachedInputPrice}
            baseValue={model.basePricing.cachedInputPrice}
            lang={lang}
          />
          <PricingCell
            label={ui.cacheWrite}
            value={model.cacheWritePrice}
            baseValue={model.basePricing.cacheWritePrice}
            lang={lang}
          />
        </div>
        {model.offPeakPricing && (
          // 时段档（OFF_PEAK）：静态并列展示空闲价，不表达"当前生效"；四价对照放 tooltip，时段规则见详情页
          <div
            className="api-price-panel-label"
            style={{ marginTop: 6, color: "#2F7D5D", cursor: "help" }}
            title={
              (lang === "zh" ? "空闲时段四价" : "Off-peak prices") +
              ` — input ${formatPrice(model.offPeakPricing.inputPricePerMToken, lang)}` +
              ` / cache read ${formatPrice(model.offPeakPricing.cachedInputPrice, lang)}` +
              ` / cache write ${formatPrice(model.offPeakPricing.cacheWritePrice, lang)}` +
              ` / output ${formatPrice(model.offPeakPricing.outputPricePerMToken, lang)}`
            }
          >
            {lang === "zh" ? "空闲时段" : "Off-peak"}: In {formatPrice(model.offPeakPricing.inputPricePerMToken, lang)}
            {" / "}Out {formatPrice(model.offPeakPricing.outputPricePerMToken, lang)}
          </div>
        )}
      </aside>
    </article>
  );
}

export default function ModelsPage() {
  const { i18n } = useTranslation();
  const lang: Lang = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en" : "zh";
  const { models, loading, error } = useModels();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>("newest");
  const [view, setView] = useState<ViewMode>("list");
  const [activeTab, setActiveTab] = useState<ModalityKey>("text");
  const [inputFilters, setInputFilters] = useState<ModalityKey[]>([]);
  const [providerFilters, setProviderFilters] = useState<string[]>([]);
  const [contextRange, setContextRange] = useState<[number, number]>([CONTEXT_MIN, CONTEXT_MAX]);
  const [priceRange, setPriceRange] = useState<[number, number]>([0, 20]);
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    inputs: true,
    providers: true,
    context: true,
    price: true,
  });
  const [sortOpen, setSortOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const providers = useMemo(() => {
    const counts = new Map<string, number>();
    models.forEach((model) => {
      const provider = model.provider ?? "other";
      counts.set(provider, (counts.get(provider) ?? 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [models]);

  const maxPrice = useMemo(() => {
    const value = Math.max(0, ...models.map((model) => model.inputPricePerMToken));
    return Math.max(1, Math.ceil(value));
  }, [models]);

  const modalityCounts = useMemo(() => {
    const counts: Record<ModalityKey, number> = {
      text: 0,
      image: 0,
      file: 0,
      audio: 0,
      video: 0,
      embedding: 0,
    };
    for (const model of models) {
      for (const item of normalizeModalities(model.inputModalities)) {
        counts[item] += 1;
      }
    }
    return counts;
  }, [models]);

  const visibleModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models
      .filter((model) => normalizeModalities(model.inputModalities).has(activeTab))
      .filter((model) => (q ? modelSearchText(model).includes(q) : true))
      .filter((model) => hasEveryModality(model.inputModalities, inputFilters))
      .filter((model) =>
        providerFilters.length ? providerFilters.includes(model.provider ?? "other") : true,
      )
      .filter((model) => {
        const context = model.contextLength ?? 0;
        return context >= contextRange[0] && context <= contextRange[1];
      })
      .filter(
        (model) =>
          model.inputPricePerMToken >= priceRange[0] && model.inputPricePerMToken <= priceRange[1],
      )
      .sort((a, b) => {
        if (sort === "context") return (b.contextLength ?? 0) - (a.contextLength ?? 0);
        if (sort === "price-low") return a.inputPricePerMToken - b.inputPricePerMToken;
        if (sort === "tokens") return (b.contextLength ?? 0) - (a.contextLength ?? 0);
        const ta = a.releaseAt ? new Date(a.releaseAt).getTime() : 0;
        const tb = b.releaseAt ? new Date(b.releaseAt).getTime() : 0;
        return tb - ta || a.displayName.localeCompare(b.displayName);
      });
  }, [activeTab, contextRange, inputFilters, models, priceRange, providerFilters, search, sort]);

  const compareModels = useMemo(() => {
    const byName = new Map(models.map((model) => [model.modelName, model]));
    return compareIds.map((id) => byName.get(id)).filter((model): model is UnifiedModel => Boolean(model));
  }, [compareIds, models]);
  const comparePanelOpen = compareMode && compareModels.length > 0;

  const sortOptions: Array<{ id: SortKey; label: string }> = [
    { id: "newest", label: "Newest" },
    { id: "tokens", label: "Most tokens" },
    { id: "context", label: "Largest context" },
    { id: "price-low", label: "Lowest price" },
  ];
  const activeSortLabel = sortOptions.find((item) => item.id === sort)?.label ?? "Newest";

  function toggleSection(id: string) {
    setOpenSections((current) => ({ ...current, [id]: !current[id] }));
  }

  function toggleInput(value: ModalityKey) {
    setInputFilters((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  }

  function toggleProvider(value: string) {
    setProviderFilters((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  }

  function clearFilters() {
    setSearch("");
    setInputFilters([]);
    setProviderFilters([]);
    setContextRange([CONTEXT_MIN, CONTEXT_MAX]);
    setPriceRange([0, maxPrice]);
  }

  function toggleCompare(model: UnifiedModel) {
    setCompareIds((current) =>
      current.includes(model.modelName)
        ? current.filter((item) => item !== model.modelName)
        : [...current, model.modelName],
    );
  }

  function copyModelName(model: UnifiedModel) {
    navigator.clipboard.writeText(model.modelName).catch(() => {});
    setCopiedId(model.modelName);
    window.setTimeout(() => setCopiedId(null), 1500);
  }

  return (
    <div className={`api-shell ${comparePanelOpen ? "is-compare-open" : ""}`}>
      <aside className="api-sidebar">
        <FilterSection id="inputs" label="Input Modalities" open={openSections.inputs} onToggle={toggleSection}>
          <div className="api-filter-list">
            {INPUT_OPTIONS.map(({ id, label, Icon }) => (
              <Checkbox
                key={id}
                checked={inputFilters.includes(id)}
                onChange={() => toggleInput(id)}
                label={label}
                icon={<Icon size={14} strokeWidth={1.8} />}
              />
            ))}
          </div>
        </FilterSection>

        <FilterSection id="providers" label="Provider" open={openSections.providers} onToggle={toggleSection}>
          <div className="api-filter-list">
            {providers.map(([provider]) => (
              <Checkbox
                key={provider}
                checked={providerFilters.includes(provider)}
                onChange={() => toggleProvider(provider)}
                label={providerLabel(provider)}
                icon={<ProviderLogo provider={provider} size={14} />}
              />
            ))}
          </div>
        </FilterSection>

        <FilterSection id="context" label="Context Length" open={openSections.context} onToggle={toggleSection}>
          <RangeSlider
            min={CONTEXT_MIN}
            max={CONTEXT_MAX}
            step={1_000}
            value={contextRange}
            onChange={setContextRange}
            format={formatContext}
          />
        </FilterSection>

        <FilterSection id="price" label={`Input price (${modelPriceCurrencyCode()}/M)`} open={openSections.price} onToggle={toggleSection}>
          <RangeSlider
            min={0}
            max={maxPrice}
            step={0.1}
            value={[Math.min(priceRange[0], maxPrice), Math.min(priceRange[1], maxPrice)]}
            onChange={setPriceRange}
            format={(value) => formatPrice(value, lang)}
          />
        </FilterSection>
      </aside>

      <span className="api-divider" aria-hidden />

      <main className="api-main">
        <div className="api-main-header">
          <header className="api-main-head">
            <div className="api-main-title-wrap">
              <h1 className="api-main-title">Models</h1>
              <label className="api-search-trigger">
                <Search size={14} strokeWidth={1.8} />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search models"
                  style={{
                    minWidth: 0,
                    width: "100%",
                    border: 0,
                    outline: 0,
                    background: "transparent",
                    color: "inherit",
                    font: "inherit",
                  }}
                />
                {search && <span className="api-search-trigger-chip">{visibleModels.length}</span>}
              </label>
            </div>
            <div className="api-main-actions">
              {compareMode && compareIds.length > 0 && (
                <div className="api-compare-inline">
                  <span className="api-compare-inline-count">
                    <span className="api-compare-inline-num">{compareIds.length}</span>
                    selected
                  </span>
                  <button type="button" className="api-compare-inline-clear" onClick={() => setCompareIds([])}>
                    Clear
                  </button>
                </div>
              )}
              <button
                type="button"
                className={`api-btn ${compareMode ? "is-on" : ""}`}
                onClick={() => {
                  setCompareMode((value) => !value);
                  setCompareIds([]);
                }}
              >
                <GitCompare size={14} strokeWidth={1.8} />
                Compare
              </button>

              <div className="api-sort-wrap">
                <button
                  type="button"
                  className={`api-sort ${sortOpen ? "is-open" : ""}`}
                  onClick={() => setSortOpen((value) => !value)}
                  aria-haspopup="listbox"
                  aria-expanded={sortOpen}
                >
                  <ArrowDownUp size={13} strokeWidth={1.8} />
                  <span>{activeSortLabel}</span>
                  <ChevronDown size={12} strokeWidth={1.8} className="api-sort-chevron" />
                </button>
                {sortOpen && (
                  <ul className="api-sort-menu" role="listbox">
                    {sortOptions.map((option) => (
                      <li key={option.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={sort === option.id}
                          className={`api-sort-item ${sort === option.id ? "is-on" : ""}`}
                          onClick={() => {
                            setSort(option.id);
                            setSortOpen(false);
                          }}
                        >
                          <span className="api-sort-item-check" aria-hidden>
                            {sort === option.id ? <Check size={12} strokeWidth={2.2} /> : null}
                          </span>
                          {option.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="api-view-toggle">
                <button
                  type="button"
                  className={view === "grid" ? "is-on" : ""}
                  onClick={() => setView("grid")}
                  aria-label="Grid view"
                >
                  <LayoutGrid size={14} strokeWidth={1.8} />
                </button>
                <button
                  type="button"
                  className={view === "list" ? "is-on" : ""}
                  onClick={() => setView("list")}
                  aria-label="List view"
                >
                  <Rows3 size={14} strokeWidth={1.8} />
                </button>
              </div>
            </div>
          </header>

          <nav className="api-tabs" role="tablist">
            {MODALITIES.map((item) => {
              const Icon = item.Icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`api-tab ${active ? "is-on" : ""}`}
                  onClick={() => setActiveTab(item.id)}
                  role="tab"
                  aria-selected={active}
                >
                  <Icon size={13} strokeWidth={1.8} />
                  <span>{item.label}</span>
                  <span className="api-tab-count">{modalityCounts[item.id] ?? 0}</span>
                  {active && <span className="api-tab-underline" />}
                </button>
              );
            })}
          </nav>
        </div>

        <section className={`api-model-list ${comparePanelOpen ? "has-compare" : ""}`}>
          <div className="api-model-list-scroll">
            <div className={`api-list-inner ${view === "grid" ? "is-grid" : ""} ${visibleModels.length === 0 ? "is-empty" : ""}`}>
              {loading ? (
                <EmptyState
                  title="Loading models"
                  text="Raytone is loading the live model catalog."
                  action="Refresh"
                  onClear={() => window.location.reload()}
                />
              ) : error ? (
                <EmptyState
                  title="No models match"
                  text="The model catalog is unavailable. Check the API service or retry."
                  action="Retry"
                  onClear={() => window.location.reload()}
                />
              ) : visibleModels.length === 0 ? (
                <EmptyState
                  title="No models match"
                  text="Try widening the context length or price range, or clearing some provider selections."
                  action="Clear all filters"
                  onClear={clearFilters}
                />
              ) : (
                visibleModels.map((model) => (
                  <ModelCard
                    key={model.modelName}
                    model={model}
                    lang={lang}
                    copied={copiedId === model.modelName}
                    compareMode={compareMode}
                    selected={compareIds.includes(model.modelName)}
                    onCopy={copyModelName}
                    onToggleCompare={toggleCompare}
                  />
                ))
              )}
            </div>
          </div>

          {comparePanelOpen && (
            <ComparePanel
              models={compareModels}
              lang={lang}
              onClose={() => {
                setCompareMode(false);
                setCompareIds([]);
              }}
              onRemove={toggleCompare}
              onClear={() => setCompareIds([])}
            />
          )}
        </section>
      </main>
    </div>
  );
}
