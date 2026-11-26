export type ApiKeyUsageProtocol = "anthropic" | "openai";
export type ApiKeyUsageShell = "posix" | "cmd" | "powershell";

export const ANTHROPIC_MESSAGES_ENDPOINT = "/v1/messages";
export interface ApiKeyUsageGuideInput {
  protocol: ApiKeyUsageProtocol;
  shell: ApiKeyUsageShell;
  plainKey: string;
  gatewayBaseUrl: string;
  apiBaseUrl: string;
  modelName: string;
}

export interface ApiKeyUsageGuideSample {
  baseUrl: string;
  endpoint: string;
  envCommand: string;
  curlCommand: string;
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}

function quoteForShell(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function buildEnvCommand(vars: Array<[string, string]>, shell: ApiKeyUsageShell) {
  if (shell === "cmd") {
    return vars.map(([key, value]) => `set "${key}=${value.replace(/"/g, '\\"')}"`).join("\n");
  }
  if (shell === "powershell") {
    return vars.map(([key, value]) => `$env:${key}=${quoteForShell(value)}`).join("\n");
  }
  return vars.map(([key, value]) => `export ${key}=${quoteForShell(value)}`).join("\n");
}

export function buildApiKeyUsageGuideSample({
  protocol,
  shell,
  plainKey,
  gatewayBaseUrl,
  apiBaseUrl,
  modelName,
}: ApiKeyUsageGuideInput): ApiKeyUsageGuideSample {
  const gatewayBase = trimTrailingSlash(gatewayBaseUrl);
  const apiBase = trimTrailingSlash(apiBaseUrl);

  if (protocol === "anthropic") {
    const endpoint = `${gatewayBase}${ANTHROPIC_MESSAGES_ENDPOINT}`;
    return {
      baseUrl: gatewayBase,
      endpoint,
      envCommand: buildEnvCommand(
        [
          ["ANTHROPIC_BASE_URL", gatewayBase],
          ["ANTHROPIC_AUTH_TOKEN", plainKey],
          ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"],
        ],
        shell,
      ),
      curlCommand: `curl --request POST \\
  --url ${endpoint} \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${plainKey}" \\
  -H "anthropic-version: 2023-06-01" \\
  -d '{
    "model": "${modelName}",
    "max_tokens": 1024,
    "messages": [
      {"role": "user", "content": "Hello"}
    ]
  }'`,
    };
  }

  const endpoint = `${apiBase}/chat/completions`;
  return {
    baseUrl: apiBase,
    endpoint,
    envCommand: buildEnvCommand(
      [
        ["OPENAI_BASE_URL", apiBase],
        ["OPENAI_API_KEY", plainKey],
      ],
      shell,
    ),
    curlCommand: `curl --request POST \\
  --url ${endpoint} \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${plainKey}" \\
  -d '{
    "model": "${modelName}",
    "messages": [
      {"role": "user", "content": "Hello"}
    ]
  }'`,
  };
}
