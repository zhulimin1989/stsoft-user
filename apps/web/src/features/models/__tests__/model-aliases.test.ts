import { describe, expect, it } from "vitest";
import { resolveModelDisplayName } from "../model-aliases";

describe("resolveModelDisplayName", () => {
  it("lets explicit configured display names override local aliases", () => {
    expect(resolveModelDisplayName("kimi-k2.5", "Kimi-K2.5")).toBe("Kimi-K2.5");
  });

  it("keeps local aliases ahead of provider-prefixed technical IDs", () => {
    expect(resolveModelDisplayName("gpt-4o", "openai/gpt-4o")).toBe("GPT-4o");
  });
});
