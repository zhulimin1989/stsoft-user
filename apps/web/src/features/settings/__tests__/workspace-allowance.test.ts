import { describe, expect, it } from "vitest";
import {
  hasWorkspaceAllowanceLimit,
  MAX_WORKSPACE_ALLOWANCE_AMOUNT,
  resolveAllowanceCents,
} from "../workspace-allowance";

describe("resolveAllowanceCents", () => {
  it("maps unlimited mode to null", () => {
    expect(resolveAllowanceCents("unlimited", "500")).toBeNull();
    expect(resolveAllowanceCents("unlimited", "")).toBeNull();
  });

  it("maps empty or zero limited amount to null", () => {
    expect(resolveAllowanceCents("limited", "")).toBeNull();
    expect(resolveAllowanceCents("limited", "  ")).toBeNull();
    expect(resolveAllowanceCents("limited", "0")).toBeNull();
    expect(resolveAllowanceCents("limited", "0.00")).toBeNull();
  });

  it("maps positive dollars to cents", () => {
    expect(resolveAllowanceCents("limited", "500")).toBe(50000);
    expect(resolveAllowanceCents("limited", "12.34")).toBe(1234);
  });

  it("accepts the maximum allowed amount", () => {
    expect(resolveAllowanceCents("limited", String(MAX_WORKSPACE_ALLOWANCE_AMOUNT))).toBe(
      MAX_WORKSPACE_ALLOWANCE_AMOUNT * 100,
    );
  });

  it("rejects negative, non-numeric, or over-max amounts", () => {
    expect(resolveAllowanceCents("limited", "-1")).toBe("invalid");
    expect(resolveAllowanceCents("limited", "abc")).toBe("invalid");
    expect(resolveAllowanceCents("limited", String(MAX_WORKSPACE_ALLOWANCE_AMOUNT + 1))).toBe(
      "invalid",
    );
  });
});

describe("hasWorkspaceAllowanceLimit", () => {
  it("is false for null/undefined/zero", () => {
    expect(hasWorkspaceAllowanceLimit(null)).toBe(false);
    expect(hasWorkspaceAllowanceLimit(undefined)).toBe(false);
    expect(hasWorkspaceAllowanceLimit(0)).toBe(false);
  });

  it("is true for positive cents", () => {
    expect(hasWorkspaceAllowanceLimit(1)).toBe(true);
    expect(hasWorkspaceAllowanceLimit(50000)).toBe(true);
  });
});
