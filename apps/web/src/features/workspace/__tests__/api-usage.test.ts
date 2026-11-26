import { describe, expect, it } from "vitest";
import {
  aggregateApiUsageStats,
  getApiUsageRegularInputTokens,
  getApiUsageTokenParts,
  getApiUsageTotalTokens,
  type ApiUsageItem,
} from "../api-usage";

describe("aggregateApiUsageStats", () => {
  it("treats negative cost values as positive spend", () => {
    const items: ApiUsageItem[] = [
      {
        id: "usage-1",
        source: "api_key",
        apiKeyId: "key-1",
        model: "kimi-k2.5",
        promptTokens: 100,
        completionTokens: 20,
        totalTokens: 120,
        costCents: null,
        costUsd: -1.23,
        createdAt: "2026-05-08T00:00:00.000Z",
      },
    ];

    const stats = aggregateApiUsageStats(items);

    expect(stats.totalCostUsd).toBe(1.23);
    expect(stats.totalCostCents).toBe(123);
    expect(stats.dailyUsage[0].cost).toBe(123);
  });

  it("normalizes split spend values without floating point tails", () => {
    const baseItem = {
      source: "api_key" as const,
      apiKeyId: "key-1",
      model: "kimi-k2.7",
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costCents: null,
      createdAt: "2026-06-16T02:18:58.493Z",
    };
    const items: ApiUsageItem[] = [
      { ...baseItem, id: "usage-1", costAmount: "0.0008600000000000001" },
      { ...baseItem, id: "usage-2", costAmount: "0.00021300000000000003" },
      { ...baseItem, id: "usage-3", costAmount: "0.007070999999999999" },
      { ...baseItem, id: "usage-4", costAmount: "0.0034639999999999996" },
    ];

    const stats = aggregateApiUsageStats(items);

    expect(stats.totalCostUsd).toBe(0.011608);
    expect(stats.totalCostCents).toBe(1.1608);
    expect(stats.dailyUsage[0].cost).toBe(1.1608);
    expect(String(stats.totalCostUsd)).toBe("0.011608");
  });

  it("uses token buckets for totals when cached reads are excluded from recorded total", () => {
    const item: ApiUsageItem = {
      id: "usage-cache",
      source: "api_key",
      apiKeyId: "key-1",
      model: "g1m-5",
      promptTokens: 96_064,
      cachedInputTokens: 96_064,
      cacheWriteInputTokens: 0,
      completionTokens: 252,
      totalTokens: 252,
      costCents: null,
      costUsd: 0.0921,
      createdAt: "2026-05-11T05:41:58.000Z",
    };

    expect(getApiUsageRegularInputTokens(item)).toBe(0);
    expect(getApiUsageTotalTokens(item)).toBe(96_316);

    const stats = aggregateApiUsageStats([item]);
    expect(stats.totalTokens).toBe(96_316);
    expect(stats.dailyUsage[0].tokens).toBe(96_316);
    expect(stats.modelUsage[0].tokens).toBe(96_316);
  });

  it("splits token buckets into input/cache read/cache write/output rows", () => {
    const item: ApiUsageItem = {
      id: "usage-breakdown",
      source: "api_key",
      apiKeyId: "key-1",
      model: "claude-sonnet",
      promptTokens: 1_000,
      cachedInputTokens: 400,
      cacheWriteInputTokens: 200,
      completionTokens: 50,
      totalTokens: 1_050,
      costCents: null,
      costUsd: 0.01,
      createdAt: "2026-05-11T05:41:58.000Z",
    };

    expect(getApiUsageTokenParts(item)).toEqual([
      { key: "input", label: "input", tokens: 400 },
      { key: "cache_read", label: "cache read", tokens: 400 },
      { key: "cache_write", label: "cache write", tokens: 200 },
      { key: "output", label: "output", tokens: 50 },
    ]);
  });
});
