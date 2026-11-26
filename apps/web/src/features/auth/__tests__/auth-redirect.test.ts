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

  it("allows the Raytone landing origins", () => {
    expect(getSafeAuthRedirect("https://raytone.ai/")).toBe("https://raytone.ai/");
    expect(getSafeAuthRedirect("https://www.raytone.ai/about")).toBe("https://www.raytone.ai/about");
  });

  it("allows explicitly configured external redirect origins", () => {
    vi.stubEnv("VITE_ALLOWED_EXTERNAL_REDIRECT_ORIGINS", "https://preview.raytone.ai");
    expect(getSafeAuthRedirect("https://preview.raytone.ai/return")).toBe(
      "https://preview.raytone.ai/return",
    );
  });

  it("detects absolute http redirects", () => {
    expect(isExternalAuthRedirect("https://raytone.ai/")).toBe(true);
    expect(isExternalAuthRedirect("/activity")).toBe(false);
  });
});

