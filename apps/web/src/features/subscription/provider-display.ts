export interface ProviderDisplaySource {
  provider?: string | null;
  providerCode?: string | null;
  providerLineCode?: string | null;
  upstreamProductId?: string | null;
  fallback?: string | null;
}

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  azure: "Azure OpenAI",
  azure_openai: "Azure OpenAI",
  baichuan: "百川",
  bytedance: "ByteDance",
  cohere: "Cohere",
  doubao: "豆包",
  gemini: "Gemini",
  glm: "智谱",
  glm_coding: "智谱",
  google: "Google",
  kimi: "Kimi",
  minimax: "MiniMax",
  moonshot: "Kimi",
  openai: "OpenAI",
  qwen: "通义千问",
  zhipu: "智谱",
};

const PRODUCT_DISPLAY_ALIASES: Record<string, string> = {
  "GLM Coding Pro": "GLM Coding Pro V2",
};

function normalizeToken(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function prettifyToken(value: string): string {
  return value
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function productDisplayName(name: string | null | undefined, fallback = ""): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return fallback;
  return PRODUCT_DISPLAY_ALIASES[trimmed] ?? trimmed;
}

function resolveProviderDisplayName(source: ProviderDisplaySource): string {
  const provider = normalizeToken(source.provider);
  if (provider) return PROVIDER_LABELS[provider] ?? prettifyToken(provider);

  const providerCode = normalizeToken(source.providerCode);
  if (providerCode) return PROVIDER_LABELS[providerCode] ?? prettifyToken(providerCode);

  const providerLineCode = normalizeToken(source.providerLineCode);
  if (providerLineCode) return PROVIDER_LABELS[providerLineCode] ?? prettifyToken(providerLineCode);

  const upstreamProductId = source.upstreamProductId?.trim();
  if (upstreamProductId) return upstreamProductId;

  const fallback = source.fallback?.trim();
  if (fallback) return fallback;

  return "Provider";
}

export function providerDisplayName(source: ProviderDisplaySource): string {
  return productDisplayName(resolveProviderDisplayName(source), "Provider");
}
