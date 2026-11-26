import { describe, expect, it } from "vitest";
import { productDisplayName, providerDisplayName } from "../provider-display";

describe("providerDisplayName", () => {
  it("prefers structured provider over provider line and product fallback", () => {
    expect(providerDisplayName({
      provider: "moonshot",
      providerCode: "zhipu",
      providerLineCode: "zhipu_cn",
      fallback: "CodingPlan resale",
    })).toBe("Kimi");
  });

  it("uses structured provider code when provider is absent", () => {
    expect(providerDisplayName({
      providerCode: "azure_openai",
      fallback: "Vendor package",
    })).toBe("Azure OpenAI");
  });

  it("uses provider line code before generic product fallback", () => {
    expect(providerDisplayName({
      providerLineCode: "custom-line-01",
      fallback: "CodingPlan resale",
    })).toBe("Custom Line 01");
  });

  it("uses upstream product id before generic product fallback", () => {
    expect(providerDisplayName({
      upstreamProductId: "vendor-package-001",
      fallback: "CodingPlan resale",
    })).toBe("vendor-package-001");
  });

  it("does not infer provider from plan names or descriptions", () => {
    expect(providerDisplayName({
      fallback: "GLM Pro Annual",
    })).toBe("GLM Pro Annual");
  });

  it("aliases GLM Coding Pro product fallback to V2", () => {
    expect(providerDisplayName({
      fallback: "GLM Coding Pro",
    })).toBe("GLM Coding Pro V2");
  });
});

describe("productDisplayName", () => {
  it("aliases GLM Coding Pro to V2", () => {
    expect(productDisplayName("GLM Coding Pro")).toBe("GLM Coding Pro V2");
  });

  it("leaves other product names unchanged", () => {
    expect(productDisplayName("Kimi")).toBe("Kimi");
  });

  it("uses fallback when the name is empty", () => {
    expect(productDisplayName("  ", "TokenPlan")).toBe("TokenPlan");
  });
});
