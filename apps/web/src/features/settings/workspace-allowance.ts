export type AllowanceMode = "unlimited" | "limited";

/** Workspace 预算金额上限（元，含小数分时按元比较）。 */
export const MAX_WORKSPACE_ALLOWANCE_AMOUNT = 9_999_999;

/**
 * Workspace 预算：不限制 / 金额为 0 或空 → null（无上限）；
 * 正数金额 → cents；非法输入或超过上限 → "invalid"。
 */
export function resolveAllowanceCents(
  mode: AllowanceMode,
  amountInput: string,
): number | null | "invalid" {
  if (mode === "unlimited") return null;
  const trimmedAmount = amountInput.trim();
  if (!trimmedAmount) return null;
  const amount = Number(trimmedAmount);
  if (!Number.isFinite(amount) || amount < 0) return "invalid";
  if (amount === 0) return null;
  if (amount > MAX_WORKSPACE_ALLOWANCE_AMOUNT) return "invalid";
  return Math.round(amount * 100);
}

export function hasWorkspaceAllowanceLimit(allowanceCents: number | null | undefined): boolean {
  return allowanceCents != null && allowanceCents > 0;
}
