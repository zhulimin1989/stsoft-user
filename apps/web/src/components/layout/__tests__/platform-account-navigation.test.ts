import { describe, expect, it } from "vitest";

import {
  API_DEFAULT_PATH,
  accountSwitchReplacePath,
  isTokenPlanPath,
  shouldShowTokenPlanNavigation,
} from "../platform-account-navigation";

describe("platform account navigation", () => {
  it("hides TokenPlan only for enterprise accounts", () => {
    expect(shouldShowTokenPlanNavigation("enterprise")).toBe(false);
    expect(shouldShowTokenPlanNavigation("personal")).toBe(true);
    expect(shouldShowTokenPlanNavigation("team")).toBe(true);
    expect(shouldShowTokenPlanNavigation(null)).toBe(true);
  });

  it.each([
    "/subscription",
    "/subscription/raytone/quota",
    "/subscription/vendor/purchased",
    "/subscription/billing",
  ])("redirects TokenPlan route %s to the API default when entering enterprise", (pathname) => {
    expect(isTokenPlanPath(pathname)).toBe(true);
    expect(accountSwitchReplacePath(pathname, "enterprise")).toBe(API_DEFAULT_PATH);
  });

  it("keeps the existing switch navigation for non-TokenPlan pages", () => {
    expect(accountSwitchReplacePath("/api-keys", "enterprise")).toBeNull();
    expect(accountSwitchReplacePath("/activity", "enterprise")).toBeNull();
  });

  it("keeps the existing switch navigation when returning to a personal account", () => {
    expect(accountSwitchReplacePath("/subscription/raytone/quota", "personal")).toBeNull();
  });
});
