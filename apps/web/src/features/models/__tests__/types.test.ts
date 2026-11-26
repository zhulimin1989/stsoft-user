import { describe, expect, it } from "vitest";
import { fromCatalog, fromLite, type ModelCatalogItem } from "../types";

function catalogItem(overrides: Partial<ModelCatalogItem> = {}): ModelCatalogItem {
  return {
    id: "model-1",
    modelName: "gpt-4o",
    displayName: null,
    provider: "openai",
    modelId: "openai/gpt-4o",
    description: null,
    inputModalities: ["text"],
    outputModalities: ["text"],
    contextLength: 128_000,
    maxOutputTokens: 16_384,
    providerLogo: null,
    displayOrder: 0,
    releaseAt: null,
    tags: [],
    supportedFeatures: [],
    inputPricePerMToken: 2.5,
    outputPricePerMToken: 10,
    cachedInputPrice: null,
    cacheWritePrice: null,
    cacheWrite5minPrice: null,
    cacheWrite1hPrice: null,
    batchDiscount: null,
    ...overrides,
  };
}

describe("fromCatalog", () => {
  it("uses billing displayName for presentation without changing modelName", () => {
    const model = fromCatalog(catalogItem({ displayName: "GPT-4o 用户版" }));

    expect(model.displayName).toBe("GPT-4o 用户版");
    expect(model.modelName).toBe("gpt-4o");
  });

  it("treats a configured displayName containing a slash as presentation text", () => {
    const model = fromCatalog(catalogItem({ displayName: "OpenAI / GPT-4o 用户版" }));

    expect(model.displayName).toBe("OpenAI / GPT-4o 用户版");
    expect(model.modelName).toBe("gpt-4o");
  });

  it("keeps the existing modelId and local-alias fallback during rolling deployment", () => {
    const model = fromCatalog(catalogItem({ displayName: undefined }));

    expect(model.displayName).toBe("GPT-4o");
    expect(model.modelName).toBe("gpt-4o");
  });

  it("uses the API-key option label for display while preserving its runtime value", () => {
    const model = fromLite({
      label: "OpenAI / GPT-4o 用户版",
      value: "gpt-4o",
      inputPrice: 2.5,
      outputPrice: 10,
    });

    expect(model.displayName).toBe("OpenAI / GPT-4o 用户版");
    expect(model.modelName).toBe("gpt-4o");
  });
});
