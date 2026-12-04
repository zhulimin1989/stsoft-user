import { afterEach, describe, expect, it, vi } from "vitest";
import { getSafeAuthRedirect, isExternalAuthRedirect } from "../auth-redirect";

describe("auth redirect safety", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps same-origin relative redirects", () => {
    expect(getSafeAuthRedirect("/models?tab=api#top")).toBe("/models?tab=api#top");
  });

  it("rejects protocol-relative and untrusted absolute redirects", () => {
    expect(getSafeAuthRedirect("//evil.example/path")).toBe("/activity");
    expect(getSafeAuthRedirect("https://evil.example/path")).toBe("/activity");
    expect(getSafeAuthRedirect("javascript:alert(1)")).toBe("/activity");
  });

  it("allows the STSoft landing origins", () => {
    expect(getSafeAuthRedirect("https://stsoft.ai/")).toBe("https://stsoft.ai/");
    expect(getSafeAuthRedirect("https://www.stsoft.ai/about")).toBe("https://www.stsoft.ai/about");
  });

  it("allows explicitly configured external redirect origins", () => {
    vi.stubEnv("VITE_ALLOWED_EXTERNAL_REDIRECT_ORIGINS", "https://preview.stsoft.ai");
    expect(getSafeAuthRedirect("https://preview.stsoft.ai/return")).toBe(
      "https://preview.stsoft.ai/return",
    );
  });

  it("detects absolute http redirects", () => {
    expect(isExternalAuthRedirect("https://stsoft.ai/")).toBe(true);
    expect(isExternalAuthRedirect("/activity")).toBe(false);
  });
});

