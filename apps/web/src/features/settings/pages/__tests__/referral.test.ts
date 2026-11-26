import { describe, expect, it } from "vitest";
import { buildReferralLink, isNoProgram } from "../referral";
import { ApiError } from "@/lib/api-client";

describe("buildReferralLink", () => {
  it("uses ?ref= so lib/attribution.ts picks it up on landing", () => {
    // attribution.ts 只认 `ref` 和 `referralCode` 两个参数名;换成别的名字链接会静默
    // 失去归因(用户照样能注册,但算不到推荐人头上),所以这里钉住参数名。
    expect(buildReferralLink("https://platform.iruidong.com", "A2BC4DEF")).toBe(
      "https://platform.iruidong.com/register?ref=A2BC4DEF",
    );
  });

  it("does not double the slash when origin already ends with one", () => {
    expect(buildReferralLink("https://platform.iruidong.com/", "CODE1234")).toBe(
      "https://platform.iruidong.com/register?ref=CODE1234",
    );
  });

  it("url-encodes the code so a malformed code cannot break the query string", () => {
    expect(buildReferralLink("https://x.test", "A B&C")).toBe("https://x.test/register?ref=A%20B%26C");
  });
});

describe("isNoProgram", () => {
  it("treats billing's business 404 as 「没有活动」", () => {
    expect(isNoProgram(new ApiError("当前没有可用的邀请活动", "NOT_FOUND", 404))).toBe(true);
  });

  it("does NOT swallow a missing-route 404 as 「没有活动」", () => {
    // 2026-09-11 真实故障:billing runtime 没挂 ReferralsUserController,
    // 返回的正是这条。早期实现把它渲染成「没有推介活动」,把路由缺失伪装成数据缺失。
    expect(
      isNoProgram(new ApiError("Cannot GET /api/user/referral-code", "NOT_FOUND", 404)),
    ).toBe(false);
  });

  it("does not treat non-404 failures as 「没有活动」", () => {
    expect(isNoProgram(new ApiError("未登录", "AUTH_UNAUTHORIZED", 401))).toBe(false);
    expect(isNoProgram(new ApiError("活动", "X", 500))).toBe(false);
    expect(isNoProgram(new Error("network down"))).toBe(false);
  });
});
