import { describe, expect, it } from "vitest";
import { buildApiKeyUsageGuideSample } from "@/features/subscription/api-key-usage-guide";

describe("buildApiKeyUsageGuideSample", () => {
  it("builds Anthropic protocol snippets with gateway base URL", () => {
    const sample = buildApiKeyUsageGuideSample({
      protocol: "anthropic",
      shell: "posix",
      plainKey: "rk-secret",
      gatewayBaseUrl: "https://api.raytone.ai/",
      apiBaseUrl: "https://api.raytone.ai/v1/",
      modelName: "claude-sonnet-current",
    });

    expect(sample.baseUrl).toBe("https://api.raytone.ai");
    expect(sample.endpoint).toBe("https://api.raytone.ai/v1/messages");
    expect(sample.envCommand).toContain('export ANTHROPIC_BASE_URL="https://api.raytone.ai"');
    expect(sample.envCommand).toContain('export ANTHROPIC_AUTH_TOKEN="rk-secret"');
    expect(sample.curlCommand).toContain("-H \"anthropic-version: 2023-06-01\"");
    expect(sample.curlCommand).toContain('"model": "claude-sonnet-current"');
  });

  it("builds OpenAI protocol snippets with /v1 API base URL", () => {
    const sample = buildApiKeyUsageGuideSample({
      protocol: "openai",
      shell: "powershell",
      plainKey: "rk-secret",
      gatewayBaseUrl: "https://api.raytone.ai/",
      apiBaseUrl: "https://api.raytone.ai/v1/",
      modelName: "glm-current",
    });

    expect(sample.baseUrl).toBe("https://api.raytone.ai/v1");
    expect(sample.endpoint).toBe("https://api.raytone.ai/v1/chat/completions");
    expect(sample.envCommand).toContain('$env:OPENAI_BASE_URL="https://api.raytone.ai/v1"');
    expect(sample.envCommand).toContain('$env:OPENAI_API_KEY="rk-secret"');
    expect(sample.curlCommand).toContain('"model": "glm-current"');
  });
});
