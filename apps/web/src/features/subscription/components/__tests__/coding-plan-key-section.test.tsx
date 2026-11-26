import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { CodingPlanKeySection } from "../coding-plan-key-section";
import { useTokenPlanApi, type TokenPlanApi } from "@/features/subscription/token-plan-api";
import type { ApiKey } from "@ruidong/shared";

vi.mock("@/features/subscription/token-plan-api", () => ({
  useTokenPlanApi: vi.fn(),
}));

function apiKey(overrides: Partial<ApiKey> = {}): ApiKey {
  return {
    id: "k1",
    userId: "user-1",
    name: "Mine",
    prefix: "rk-aaaa",
    isActive: true,
    allowedModels: null,
    budgetCents: null,
    usageCents: 0,
    lastUsedAt: null,
    createdAt: "2026-06-01",
    ...overrides,
  };
}

describe("CodingPlanKeySection", () => {
  let tokenPlanApi: TokenPlanApi;

  beforeEach(() => {
    vi.clearAllMocks();
    tokenPlanApi = {
      tenantId: "tenant-personal",
      keys: {
        listByEntitlement: vi.fn(),
        createForEntitlement: vi.fn(),
        reveal: vi.fn(),
        toggle: vi.fn(),
        delete: vi.fn(),
      },
    } as unknown as TokenPlanApi;
    vi.mocked(useTokenPlanApi).mockReturnValue(tokenPlanApi);
  });

  it("loads keys from the entitlement-scoped TokenPlan endpoint", async () => {
    vi.mocked(tokenPlanApi.keys.listByEntitlement).mockResolvedValue([
      apiKey({ codingPlanEntitlementId: "ent-1" }),
    ]);

    render(<CodingPlanKeySection productId="prod-1" entitlementId="ent-1" planName="Lite" />);

    await waitFor(() => expect(tokenPlanApi.keys.listByEntitlement).toHaveBeenCalledWith("ent-1", "prod-1"));
    expect(await screen.findByText("Mine")).toBeInTheDocument();
  });

  it("creates a key bound to the entitlement with explicit null rate limits", async () => {
    vi.mocked(tokenPlanApi.keys.listByEntitlement).mockResolvedValue([]);
    vi.mocked(tokenPlanApi.keys.createForEntitlement).mockResolvedValue({
      key: apiKey({
        id: "new",
        name: "Lite 专属 Key",
        prefix: "rk-new",
        createdAt: "2026-06-15",
        codingPlanEntitlementId: "ent-1",
      }),
      plainKey: "rk-plainsecret",
    });

    render(<CodingPlanKeySection productId="prod-1" entitlementId="ent-1" planName="Lite" />);
    await waitFor(() => expect(tokenPlanApi.keys.listByEntitlement).toHaveBeenCalled());

    // 空态下唯一的按钮即「创建 Key」（i18n 在测试环境返回原始 key，故按 role 选取）。
    fireEvent.click(screen.getByRole("button"));

    await waitFor(() => expect(tokenPlanApi.keys.createForEntitlement).toHaveBeenCalled());
    expect(tokenPlanApi.keys.createForEntitlement).toHaveBeenCalledWith(
      "ent-1",
      expect.objectContaining({
        productId: "prod-1",
        budgetCents: null,
        rateLimitRpm: null,
        rateLimitTpm: null,
        maxTokensPerCall: null,
      }),
    );
    // 明文 key 创建后一次性展示
    expect(await screen.findByText("rk-plainsecret")).toBeInTheDocument();
  });
});
