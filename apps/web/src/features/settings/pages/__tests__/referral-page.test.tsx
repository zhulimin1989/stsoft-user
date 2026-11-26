import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { api, ApiError } from "@/lib/api-client";
import ReferralPage from "../referral";

vi.mock("@/lib/api-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-client")>("@/lib/api-client");
  return { ...actual, api: { get: vi.fn() } };
});

const mockedGet = vi.mocked(api.get);

describe("ReferralPage", () => {
  beforeEach(async () => {
    mockedGet.mockReset();
    await i18n.changeLanguage("zh");
  });

  // ★ 2026-09-11 真实故障:api.get 已在 lib/api-client.ts 的 request() 里解过
  // { code, message, data } 信封(结尾 `return data.data`),页面又取了一层 .data
  // ⇒ 拿到 undefined。接口返回 200、码已生成,页面却渲染「推广链接获取失败」。
  // 本用例喂的正是 api.get 实际会给出的形状(已解包),渲染真页面来钉住取值层数。
  it("renders the link from the already-unwrapped payload", async () => {
    mockedGet.mockResolvedValue({
      code: "7SLABQTC",
      programId: "a1f5c7e2-0000-4000-8000-000000000001",
    } as never);

    render(<ReferralPage />);

    await waitFor(() => {
      expect(screen.getByDisplayValue(/\/register\?ref=7SLABQTC$/)).toBeTruthy();
    });
    expect(screen.queryByText(/获取失败|failed/i)).toBeNull();
  });

  it("shows 「没有活动」 only for billing's business 404", async () => {
    mockedGet.mockRejectedValue(new ApiError("当前没有可用的邀请活动", "NOT_FOUND", 404));
    render(<ReferralPage />);
    await waitFor(() => {
      expect(screen.getByText(/没有正在进行的推介活动|No referral program/i)).toBeTruthy();
    });
  });

  it("surfaces a missing-route 404 as a real error with technical detail", async () => {
    mockedGet.mockRejectedValue(
      new ApiError("Cannot GET /api/user/referral-code", "NOT_FOUND", 404),
    );
    render(<ReferralPage />);
    await waitFor(() => {
      expect(screen.getByText(/Cannot GET \/api\/user\/referral-code/)).toBeTruthy();
    });
    expect(screen.queryByText(/没有正在进行的推介活动/)).toBeNull();
  });
});
