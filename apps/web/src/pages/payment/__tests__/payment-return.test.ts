import { describe, expect, it } from "vitest";
import {
  paymentResultPath,
  paymentReturnButtonLabel,
  safePaymentReturnTo,
} from "@/pages/payment/payment-return";

describe("payment return helpers", () => {
  it("keeps only same-origin route paths", () => {
    expect(safePaymentReturnTo("/subscription/raytone/quota", "/activity")).toBe("/subscription/raytone/quota");
    expect(safePaymentReturnTo("https://example.com", "/activity")).toBe("/activity");
    expect(safePaymentReturnTo("//example.com/path", "/activity")).toBe("/activity");
    expect(safePaymentReturnTo(null, "/activity")).toBe("/activity");
  });

  it("builds payment result paths with returnTo", () => {
    expect(paymentResultPath("/payment/success", "/subscription/vendor/purchased")).toBe(
      "/payment/success?returnTo=%2Fsubscription%2Fvendor%2Fpurchased",
    );
  });

  it("uses a TokenPlan label for subscription returns", () => {
    expect(paymentReturnButtonLabel("/subscription/raytone/quota", "返回工作台")).toBe("返回 TokenPlan");
    expect(paymentReturnButtonLabel("/activity", "返回工作台")).toBe("返回工作台");
  });
});
