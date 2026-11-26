export const MODEL_DISPLAY_ALIASES: Record<string, string> = {
  "kimi-k2.5": "Kimi K2.5",
  "claude-3-5-haiku-20241022": "Claude 3.5 Haiku",
  "claude-3-7-sonnet-20250219": "Claude 3.7 Sonnet",
  "claude-haiku-4-5-20251001": "Claude Haiku 4.5",
  "claude-opus-4-20250514": "Claude Opus 4",
  "claude-opus-4-1-20250805": "Claude Opus 4.1",
  "claude-opus-4-5-20251101": "Claude Opus 4.5",
  "claude-opus-4-6": "Claude Opus 4.6",
  "claude-sonnet-4-20250514": "Claude Sonnet 4",
  "claude-sonnet-4-5-20250929": "Claude Sonnet 4.5",
  "deepseek-chat": "DeepSeek Chat",
  "deepseek-reasoner": "DeepSeek Reasoner",
  "gpt-4o": "GPT-4o",
  "gpt-4o-mini": "GPT-4o mini",
  "gpt-5": "GPT-5",
  "gpt-5-mini": "GPT-5 mini",
  "gpt-5.1": "GPT-5.1",
  "qwen-max": "Qwen Max",
  "qwen-plus": "Qwen Plus",
}

export function resolveModelDisplayName(modelName: string, fallback?: string | null): string {
  const configuredName = fallback?.trim()
  if (configuredName && configuredName !== modelName && !configuredName.includes("/")) {
    return configuredName
  }
  const alias = MODEL_DISPLAY_ALIASES[modelName]
  if (alias) return alias
  if (configuredName && configuredName !== modelName) return configuredName
  const parts = modelName.split("/")
  return parts[parts.length - 1] || modelName
}

export function resolveConfiguredModelDisplayName(
  modelName: string,
  configuredDisplayName?: string | null,
  legacyFallback?: string | null,
): string {
  const configuredName = configuredDisplayName?.trim()
  if (configuredName && configuredName !== modelName) return configuredName
  return resolveModelDisplayName(modelName, legacyFallback ?? configuredName)
}
