import { resolveConfiguredModelDisplayName } from "./model-aliases";

export interface BandScheduleWindow {
  /** 1=周一 … 7=周日 */
  days: number[];
  start: string;
  end: string;
}

/** OFF_PEAK 时段档：billing 算好的空闲四维实际价（成对下发或成对 null，前端不判定当前时段） */
export interface OffPeakPricingSnapshot {
  inputPricePerMToken: number;
  outputPricePerMToken: number;
  cachedInputPrice: number;
  cacheWritePrice: number;
}

export interface ModelPricingSnapshot {
  inputPricePerMToken: number;
  outputPricePerMToken: number;
  cachedInputPrice: number | null;
  cacheWritePrice: number | null;
}

// 完整 catalog 字段（来自 GET /v1/models/catalog —— 后端 ModelCatalogItem）
export interface ModelCatalogItem {
  id: string;
  modelName: string;
  displayName?: string | null;
  provider: string | null;
  modelId: string | null;
  model_id?: string | null;
  description: string | null;
  inputModalities: string[];
  outputModalities: string[];
  contextLength: number | null;
  maxOutputTokens: number | null;
  providerLogo: string | null;
  displayOrder: number;
  releaseAt: string | null;
  tags: string[];
  supportedFeatures: string[];
  inputPricePerMToken: number; // platform currency per 1M tokens
  outputPricePerMToken: number;
  cachedInputPrice: number | null;
  cacheWritePrice: number | null;
  cacheWrite5minPrice: number | null;
  cacheWrite1hPrice: number | null;
  batchDiscount: number | null;
  basePricing?: ModelPricingSnapshot;
  effectivePricing?: ModelPricingSnapshot;
  offPeakPricing?: OffPeakPricingSnapshot | null;
  offPeakSchedule?: BandScheduleWindow[] | null;
}

// 简版（来自 GET /apikeys/models）
export interface ModelOptionLite {
  label: string;
  value: string;
  inputPrice: number; // platform currency per 1M tokens
  outputPrice: number;
  baseInputPrice?: number;
  baseOutputPrice?: number;
}

// 统一展示模型（合并两种数据源）
export interface UnifiedModel {
  id: string;
  modelName: string;
  displayName: string;
  provider: string | null;
  providerLogo: string | null;
  description: string | null;
  contextLength: number | null;
  maxOutputTokens: number | null;
  tags: string[];
  inputModalities: string[];
  outputModalities: string[];
  supportedFeatures: string[];
  inputPricePerMToken: number;
  outputPricePerMToken: number;
  cachedInputPrice: number | null;
  cacheWritePrice: number | null;
  cacheWrite5minPrice: number | null;
  cacheWrite1hPrice: number | null;
  batchDiscount: number | null;
  basePricing: ModelPricingSnapshot;
  effectivePricing: ModelPricingSnapshot;
  offPeakPricing: OffPeakPricingSnapshot | null;
  offPeakSchedule: BandScheduleWindow[] | null;
  releaseAt: string | null;
  // 来源标记：catalog 字段全, lite 字段少
  source: "catalog" | "lite";
}

function normalizeCatalogProvider(provider: string | null | undefined, modelName: string): string | null {
  const normalized = provider?.trim().toLowerCase();
  if (!normalized || normalized === "other" || normalized === "unknown") return inferProvider(modelName);
  return normalized;
}

export function fromCatalog(item: ModelCatalogItem): UnifiedModel {
  const fallbackPricing: ModelPricingSnapshot = {
    inputPricePerMToken: item.inputPricePerMToken,
    outputPricePerMToken: item.outputPricePerMToken,
    cachedInputPrice: item.cachedInputPrice,
    cacheWritePrice: item.cacheWritePrice ?? item.cacheWrite5minPrice ?? item.cacheWrite1hPrice ?? null,
  };
  const basePricing = item.basePricing ?? fallbackPricing;
  const effectivePricing = item.effectivePricing ?? fallbackPricing;
  return {
    id: item.id,
    modelName: item.modelName,
    displayName: resolveConfiguredModelDisplayName(
      item.modelName,
      item.displayName,
      item.modelId ?? item.model_id ?? null,
    ),
    provider: normalizeCatalogProvider(item.provider, item.modelName),
    providerLogo: item.providerLogo,
    description: item.description,
    contextLength: item.contextLength,
    maxOutputTokens: item.maxOutputTokens,
    tags: item.tags ?? [],
    inputModalities: item.inputModalities ?? [],
    outputModalities: item.outputModalities ?? [],
    supportedFeatures: item.supportedFeatures ?? [],
    inputPricePerMToken: effectivePricing.inputPricePerMToken,
    outputPricePerMToken: effectivePricing.outputPricePerMToken,
    cachedInputPrice: effectivePricing.cachedInputPrice,
    cacheWritePrice: effectivePricing.cacheWritePrice,
    cacheWrite5minPrice: item.cacheWrite5minPrice ?? null,
    cacheWrite1hPrice: item.cacheWrite1hPrice ?? null,
    batchDiscount: item.batchDiscount,
    basePricing,
    effectivePricing,
    offPeakPricing: item.offPeakPricing ?? null,
    offPeakSchedule: item.offPeakSchedule ?? null,
    releaseAt: item.releaseAt,
    source: "catalog",
  };
}

// 从 apikeys/models 推导厂商：claude-* → anthropic, gpt-* → openai, glm-* → zhipu...
export function inferProvider(modelName: string): string | null {
  const n = modelName.toLowerCase();
  if (n.startsWith("claude")) return "anthropic";
  if (n.startsWith("gpt") || n.startsWith("o1") || n.startsWith("o3") || n.startsWith("o4")) return "openai";
  if (n.startsWith("glm")) return "zhipu";
  if (n.startsWith("minimax") || n.startsWith("mini-max") || n.startsWith("abab")) return "minimax";
  if (n.startsWith("kimi") || n.startsWith("moonshot")) return "moonshot";
  if (n.startsWith("deepseek")) return "deepseek";
  if (n.startsWith("qwen")) return "alibaba";
  if (n.startsWith("doubao") || n.startsWith("ark")) return "bytedance";
  if (n.startsWith("hunyuan")) return "tencent";
  if (n.startsWith("ernie") || n.startsWith("baidu")) return "baidu";
  if (n.startsWith("gemini")) return "google";
  return null;
}

export function fromLite(opt: ModelOptionLite): UnifiedModel {
  const basePricing: ModelPricingSnapshot = {
    inputPricePerMToken: opt.baseInputPrice ?? opt.inputPrice,
    outputPricePerMToken: opt.baseOutputPrice ?? opt.outputPrice,
    cachedInputPrice: null,
    cacheWritePrice: null,
  };
  const effectivePricing: ModelPricingSnapshot = {
    inputPricePerMToken: opt.inputPrice,
    outputPricePerMToken: opt.outputPrice,
    cachedInputPrice: null,
    cacheWritePrice: null,
  };
  return {
    id: opt.value,
    modelName: opt.value,
    displayName: resolveConfiguredModelDisplayName(opt.value, opt.label),
    provider: inferProvider(opt.value),
    providerLogo: null,
    description: null,
    contextLength: null,
    maxOutputTokens: null,
    tags: [],
    inputModalities: ["text"],
    outputModalities: ["text"],
    supportedFeatures: [],
    inputPricePerMToken: opt.inputPrice,
    outputPricePerMToken: opt.outputPrice,
    cachedInputPrice: null,
    cacheWritePrice: null,
    cacheWrite5minPrice: null,
    cacheWrite1hPrice: null,
    batchDiscount: null,
    basePricing,
    effectivePricing,
    offPeakPricing: null,
    offPeakSchedule: null,
    releaseAt: null,
    source: "lite",
  };
}
