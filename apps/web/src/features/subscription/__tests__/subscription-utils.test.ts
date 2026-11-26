import { describe, expect, it } from "vitest";
import type { Plan, PlanQuotaRuleView } from "@ruidong/shared";
import {
  WINDOW_SEC,
  creditWindowLimit,
  descriptionLines,
  displayablePlanFeatures,
  enforcedQuotaRules,
  formatResetCountdown,
  isRollingWindowExhausted,
  planTierRank,
  quotaRuleKey,
  quotaRuleStatLabel,
  quotaRuleWindowText,
  quotaWindowState,
  showsLegacyScalar,
} from "../subscription-utils";

const t = (key: string, options?: Record<string, unknown>) => {
  // 渲染逻辑测试用的极简 t：返回 key 与插值，断言键路径和参数即可
  if (!options) return key;
  return `${key}|${Object.entries(options)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(",")}`;
};

function rule(overrides: Partial<PlanQuotaRuleView> = {}): PlanQuotaRuleView {
  return {
    metric: "REQUESTS",
    windowType: "ROLLING",
    durationSec: 21600,
    durationLabel: "6h",
    limitValue: 600,
    enforced: true,
    ...overrides,
  };
}

describe("enforcedQuotaRules", () => {
  it("keeps only enforced rules（用户端展示=网关执行口径）", () => {
    const rules = [rule(), rule({ enforced: false, durationSec: 604800, durationLabel: "7d" })];
    expect(enforcedQuotaRules(rules)).toHaveLength(1);
    expect(enforcedQuotaRules(rules)[0].durationSec).toBe(21600);
  });

  it("handles undefined（无 quotaRules 字段的老响应/转售/通用套餐）", () => {
    expect(enforcedQuotaRules(undefined)).toEqual([]);
  });
});

describe("quotaRuleWindowText", () => {
  it("prefers days, then hours, then minutes, then seconds", () => {
    expect(quotaRuleWindowText(rule({ durationSec: 604800 }), t)).toBe(
      "subscription.quota.rule.window.days|n=7",
    );
    expect(quotaRuleWindowText(rule({ durationSec: 21600 }), t)).toBe(
      "subscription.quota.rule.window.hours|n=6",
    );
    expect(quotaRuleWindowText(rule({ durationSec: 1800 }), t)).toBe(
      "subscription.quota.rule.window.minutes|n=30",
    );
    expect(quotaRuleWindowText(rule({ durationSec: 90 }), t)).toBe(
      "subscription.quota.rule.window.seconds|n=90",
    );
  });
});

describe("showsLegacyScalar（回退序：enforced 规则 > 散字段(>0) > 隐藏）", () => {
  it("allows legacy scalar only when no enforced rules and value > 0", () => {
    expect(showsLegacyScalar(undefined, 60)).toBe(true);
    expect(showsLegacyScalar([], 60)).toBe(true);
    expect(showsLegacyScalar(undefined, 0)).toBe(false);
  });

  it("suppresses legacy scalar residue once enforced rules exist（存量 200000 上下文不再出场）", () => {
    expect(showsLegacyScalar([rule()], 200000)).toBe(false);
  });

  it("falls back to scalar when all rules are non-enforced（7d 规则未放行时仍回退散字段）", () => {
    expect(showsLegacyScalar([rule({ enforced: false })], 60)).toBe(true);
  });
});

describe("quotaRuleStatLabel / quotaRuleKey", () => {
  it("composes window + metric label", () => {
    expect(quotaRuleStatLabel(rule(), t)).toContain("subscription.quota.rule.statLabel");
    expect(quotaRuleStatLabel(rule(), t)).toContain("subscription.quota.rule.metric.REQUESTS");
  });

  it("builds a stable dedupe/render key", () => {
    expect(quotaRuleKey(rule())).toBe("REQUESTS:ROLLING:21600");
  });
});

describe("creditWindowLimit（CREDITS·ROLLING 取对应窗口 limit，benefits 展示用、不依赖 enforced）", () => {
  const week = rule({ metric: "CREDITS", durationSec: WINDOW_SEC.week, limitValue: 1600 });
  const fiveHour = rule({ metric: "CREDITS", durationSec: WINDOW_SEC.fiveHour, limitValue: 60 });

  it("returns the matching window's limitValue", () => {
    expect(creditWindowLimit([week, fiveHour], WINDOW_SEC.week)).toBe(1600);
    expect(creditWindowLimit([week, fiveHour], WINDOW_SEC.fiveHour)).toBe(60);
  });

  it("returns limitValue even when enforced=false（展示取模板配置，与 gate 开关无关）", () => {
    // gate 关时后端把规则全标 enforced=false，但 benefits 仍需展示套餐配置的积分额度
    expect(creditWindowLimit([{ ...week, enforced: false }], WINDOW_SEC.week)).toBe(1600);
  });

  it("ignores non-CREDITS / wrong-window / wrong-duration / undefined → null", () => {
    expect(creditWindowLimit([rule({ durationSec: WINDOW_SEC.week })], WINDOW_SEC.week)).toBeNull(); // REQUESTS
    expect(creditWindowLimit([{ ...week, windowType: "FIXED_PERIOD" }], WINDOW_SEC.week)).toBeNull();
    expect(creditWindowLimit([fiveHour], WINDOW_SEC.week)).toBeNull();
    expect(creditWindowLimit(undefined, WINDOW_SEC.week)).toBeNull();
  });
});

describe("quotaWindowState（月度 quota 耗尽 ≠ 不可用）", () => {
  it("normal when quotaCredits > 0", () => {
    expect(quotaWindowState(100, 300)).toBe("normal");
  });
  it("sustaining when quota gone but total remains（靠加油包/赠送）", () => {
    expect(quotaWindowState(0, 50)).toBe("sustaining");
    expect(quotaWindowState(-5, 50)).toBe("sustaining");
  });
  it("depleted when total pool exhausted", () => {
    expect(quotaWindowState(0, 0)).toBe("depleted");
    expect(quotaWindowState(10, -1)).toBe("depleted");
  });
  it("保守：缺字段/未加载（null/undefined）不当作耗尽 → normal", () => {
    expect(quotaWindowState(undefined, undefined)).toBe("normal");
    expect(quotaWindowState(null, null)).toBe("normal");
    expect(quotaWindowState(0, undefined)).toBe("normal"); // 有 total 才能判 sustaining/depleted
    expect(quotaWindowState(undefined, 100)).toBe("normal"); // total>0 但 quota 未知 → 不误判 sustaining
  });
});

describe("formatResetCountdown（一律精确小时 / null 额度充足）", () => {
  it("null → ample（窗口内无消耗）", () => {
    expect(formatResetCountdown(null, t)).toBe("subscription.quota.cards.window.ample");
  });
  it("uses a custom empty key when provided", () => {
    expect(formatResetCountdown(null, t, "x.empty")).toBe("x.empty");
  });
  it("小时、ceil、至少 1（不换算成天）", () => {
    expect(formatResetCountdown(4 * 3600, t)).toBe("subscription.quota.cards.window.resetInHours|n=4");
    expect(formatResetCountdown(0, t)).toBe("subscription.quota.cards.window.resetInHours|n=1");
    expect(formatResetCountdown(3 * 3600 + 1, t)).toBe("subscription.quota.cards.window.resetInHours|n=4");
  });
  it("大窗口也按小时显示（7d → 168h，不显示「7 天」）", () => {
    expect(formatResetCountdown(7 * 86400, t)).toBe("subscription.quota.cards.window.resetInHours|n=168");
    expect(formatResetCountdown(122 * 3600, t)).toBe("subscription.quota.cards.window.resetInHours|n=122");
  });
  it("unit=minutes（5h 窗口）→ 分钟、ceil、至少 1", () => {
    expect(formatResetCountdown(150 * 60, t, undefined, "minutes")).toBe(
      "subscription.quota.cards.window.resetInMinutes|n=150",
    );
    expect(formatResetCountdown(0, t, undefined, "minutes")).toBe(
      "subscription.quota.cards.window.resetInMinutes|n=1",
    );
    expect(formatResetCountdown(60 + 1, t, undefined, "minutes")).toBe(
      "subscription.quota.cards.window.resetInMinutes|n=2",
    );
  });
});

describe("isRollingWindowExhausted（窄窗口级联封顶用）", () => {
  it("已用 ≥ 预算 → true", () => {
    expect(isRollingWindowExhausted({ usedCredits: 814, budgetCredits: 800 })).toBe(true);
    expect(isRollingWindowExhausted({ usedCredits: 800, budgetCredits: 800 })).toBe(true);
  });
  it("有余量 → false", () => {
    expect(isRollingWindowExhausted({ usedCredits: 0, budgetCredits: 300 })).toBe(false);
  });
  it("预算非法(≤0) / 空 → false（不约束）", () => {
    expect(isRollingWindowExhausted({ usedCredits: 5, budgetCredits: 0 })).toBe(false);
    expect(isRollingWindowExhausted(undefined)).toBe(false);
    expect(isRollingWindowExhausted(null)).toBe(false);
  });
});

describe("descriptionLines（按 \\n 分行、trim、跳过空行）", () => {
  it("splits and drops blank lines", () => {
    expect(descriptionLines("适合个人轻量编码\n\n含 glm-4.7 / glm-5  \n")).toEqual([
      "适合个人轻量编码",
      "含 glm-4.7 / glm-5",
    ]);
  });
  it("empty / null → []", () => {
    expect(descriptionLines(null)).toEqual([]);
    expect(descriptionLines("   ")).toEqual([]);
  });
});

describe("displayablePlanFeatures（过滤用户不可见内部 marker）", () => {
  it("keeps real feature text and trims whitespace", () => {
    expect(displayablePlanFeatures({
      features: ["  适合中型 Repo 日常开发  ", "", "更快生成速度"],
    } as Plan)).toEqual(["适合中型 Repo 日常开发", "更快生成速度"]);
  });

  it("filters provider resale routing markers", () => {
    expect(displayablePlanFeatures({
      features: [
        "5x Lite 用量额度 + Lite 全量权益",
        "provider_resale:zhipu_cn",
        "provider_product:zhipu_cn:product-fef82f",
      ],
    } as Plan)).toEqual(["5x Lite 用量额度 + Lite 全量权益"]);
  });
});

describe("planTierRank（按 monthlyCredits 判档，不用月价）", () => {
  it("returns monthlyCredits", () => {
    expect(planTierRank({ monthlyCredits: 1600 } as Plan)).toBe(1600);
    expect(planTierRank({} as Plan)).toBe(0);
  });
});
