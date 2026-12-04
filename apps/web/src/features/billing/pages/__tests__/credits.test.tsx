import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isRechargeTierCentsInRange,
  normalizeCustomRechargeAmountInput,
  parseCustomRechargeAmount,
  resolveRechargeChannel,
} from "../credits";
import CreditsPage from "../credits";
import i18n from "@/i18n";
import { api } from "@/lib/api-client";

vi.mock("@/lib/api-client");
vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => true,
  getRuntimePlatformConfig: () => ({ currency: "CNY" }),
  applyBrand: (text: string) => text.replace(/\{\{brand\}\}/g, "石棠"),
}));
const tenantContextMock = vi.hoisted(() => ({
  value: {
    currentTenant: { id: "main", name: "Personal account", role: "owner", type: "personal" },
    tenants: [],
    loading: false,
    error: null,
  },
}));
vi.mock("@/features/tenant/tenant-context", () => ({
  useOptionalTenantContext: () => tenantContextMock.value,
}));

function mockCreditsPageApis(summaryOverrides: Record<string, unknown> = {}) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/billing/credits-summary") {
      return {
        balanceCents: 307,
        usedThisMonthCents: 93,
        totalGrantedCents: 400,
        currency: "CNY",
        subject: {
          tenantId: "main",
          billingAccountId: "billing-main",
          accountType: "personal",
          accountName: "Personal account",
          canRecharge: true,
        },
        ...summaryOverrides,
      };
    }
    if (path === "/billing/products") {
      return [
        {
          id: "payg-1",
          name: "PAYG",
          slug: "payg",
          billingMode: "PAY_AS_YOU_GO",
          isActive: true,
          sortOrder: 1,
        },
      ];
    }
    if (path.startsWith("/billing/recharge-tiers")) {
      return {
        items: [
          {
            id: "tier-20",
            productId: "payg-1",
            amountCents: 2000,
            bonusType: "FIXED",
            bonusValue: 0,
            bonusCents: 0,
            badge: null,
            sortOrder: 1,
          },
        ],
      };
    }
    throw new Error(`Unexpected GET ${path}`);
  });
}

describe("CreditsPage i18n", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    tenantContextMock.value = {
      currentTenant: { id: "main", name: "Personal account", role: "owner", type: "personal" },
      tenants: [],
      loading: false,
      error: null,
    };
    mockCreditsPageApis();
    await i18n.changeLanguage("en");
  });

  it("renders domestic recharge copy in English when the active language is English", async () => {
    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Recharge" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("充值")).not.toBeInTheDocument());

    expect(screen.getByText("Recharge amount")).toBeInTheDocument();
    expect(screen.queryByText("No bonus")).not.toBeInTheDocument();
    expect(screen.getByText("Recharge rules")).toBeInTheDocument();
    expect(screen.getByText("I have read and agree to the")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Recharge Agreement" })).toBeInTheDocument();
    expect(screen.queryByText("充值规则")).not.toBeInTheDocument();
    expect(screen.queryByText("无赠送")).not.toBeInTheDocument();
  });

  it("does not render enterprise credit rows for personal subjects", async () => {
    mockCreditsPageApis({
      billingAccountType: "enterprise",
      balanceCents: 4902,
      accountBalanceCents: 4802,
      creditLimitCents: 100,
      creditRemainingCents: 100,
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Recharge" })).toBeInTheDocument();
    expect(screen.queryByText("企业信用额度")).not.toBeInTheDocument();
    expect(screen.queryByText("剩余信用")).not.toBeInTheDocument();
    expect(screen.queryByText("账户钱包")).not.toBeInTheDocument();
    expect(screen.getByText("¥48.02")).toBeInTheDocument();
    expect(screen.queryByText("¥49.02")).not.toBeInTheDocument();
  });

  it("waits for tenant context and requests the summary with the explicit tenant", async () => {
    tenantContextMock.value = {
      currentTenant: null as never,
      tenants: [],
      loading: true,
      error: null,
    };
    const view = render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(api.get).not.toHaveBeenCalled();

    tenantContextMock.value = {
      currentTenant: { id: "enterprise-1", name: "Acme Ltd", role: "owner", type: "enterprise" },
      tenants: [],
      loading: false,
      error: null,
    };
    mockCreditsPageApis({
      subject: {
        tenantId: "enterprise-1",
        billingAccountId: "billing-enterprise-1",
        accountType: "enterprise",
        accountName: "Acme Ltd",
        canRecharge: true,
      },
    });
    view.rerender(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith("/billing/credits-summary", {
        tenantId: "enterprise-1",
      });
    });
  });

  it("shows an explicit error instead of spinning when no current tenant is available", async () => {
    tenantContextMock.value = {
      currentTenant: null as never,
      tenants: [],
      loading: false,
      error: null,
    };

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/No active workspace is available/)).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("reloads account data when the workspace changes and shows the backend subject", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string, options?: { tenantId?: string }) => {
      if (path === "/billing/credits-summary") {
        const tenantId = options?.tenantId ?? "missing";
        return {
          balanceCents: 307,
          usedThisMonthCents: 93,
          totalGrantedCents: 400,
          currency: "CNY",
          subject: {
            tenantId,
            billingAccountId: `billing-${tenantId}`,
            accountType: tenantId.startsWith("enterprise") ? "enterprise" : "personal",
            accountName: tenantId === "enterprise-2" ? "Beta Enterprise" : "Personal account",
            canRecharge: true,
          },
        } as never;
      }
      if (path === "/billing/products") {
        return [{
          id: "payg-1",
          name: "PAYG",
          slug: "payg",
          billingMode: "PAY_AS_YOU_GO",
          isActive: true,
          sortOrder: 1,
        }] as never;
      }
      if (path.startsWith("/billing/recharge-tiers")) return { items: [] } as never;
      throw new Error(`Unexpected GET ${path}`);
    });
    const view = render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Personal account/)).toBeInTheDocument();

    tenantContextMock.value = {
      currentTenant: {
        id: "enterprise-2",
        name: "Workspace fallback name",
        role: "owner",
        type: "enterprise",
      },
      tenants: [],
      loading: false,
      error: null,
    };
    view.rerender(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Beta Enterprise/)).toBeInTheDocument();
    expect(screen.queryByText(/17631363351/)).not.toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith("/billing/credits-summary", { tenantId: "main" });
    expect(api.get).toHaveBeenCalledWith("/billing/credits-summary", { tenantId: "enterprise-2" });
  });

  it("only allows the owner role to recharge", async () => {
    tenantContextMock.value = {
      currentTenant: { id: "enterprise-1", name: "Acme Ltd", role: "member", type: "enterprise" },
      tenants: [],
      loading: false,
      error: null,
    };
    mockCreditsPageApis({
      subject: {
        tenantId: "enterprise-1",
        billingAccountId: "billing-enterprise-1",
        accountType: "enterprise",
        accountName: "Acme Ltd",
        canRecharge: false,
      },
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Workspace balance")).toBeInTheDocument();
    expect(screen.getByText("¥3.07")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recharge now" })).not.toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalledWith(
      expect.stringContaining("/billing/recharge-tiers"),
      expect.anything(),
    );
  });

  it("does not surface legacy provider evidence fields as account status", async () => {
    mockCreditsPageApis({
      pendingUsageCount: 2,
      pendingHoldAmount: "1.25",
      creditPolicy: { status: "EVIDENCE_PENDING", action: "FAIL_CLOSED" },
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("¥3.07")).toBeInTheDocument();
    expect(screen.queryByTestId("billing-account-status-notice")).not.toBeInTheDocument();
  });

  it("shows members real account restrictions while hiding debt amounts", async () => {
    tenantContextMock.value = {
      currentTenant: { id: "enterprise-1", name: "Acme Ltd", role: "member", type: "enterprise" },
      tenants: [],
      loading: false,
      error: null,
    };
    mockCreditsPageApis({
      subject: {
        tenantId: "enterprise-1",
        billingAccountId: "billing-enterprise-1",
        accountType: "enterprise",
        accountName: "Acme Ltd",
        canRecharge: false,
      },
      openDebtAmount: "3.75",
      accessStatus: "RESTRICTED",
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Pay-as-you-go API access is restricted")).toBeInTheDocument();
    expect(screen.getByText(/outstanding balance.*account administrator/)).toBeInTheDocument();
    expect(screen.queryByText(/¥3\.75/)).not.toBeInTheDocument();
  });

  it("fails closed when an older billing response omits canRecharge", async () => {
    mockCreditsPageApis({
      subject: {
        tenantId: "main",
        billingAccountId: "billing-main",
        accountType: "personal",
        accountName: "Legacy personal account",
      },
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Legacy personal account/)).toBeInTheDocument();
    const rechargeButton = screen.getByRole("button", { name: "Recharge now" });
    expect(rechargeButton).toBeDisabled();
    fireEvent.click(rechargeButton);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("blocks an owner when the backend explicitly denies recharge", async () => {
    mockCreditsPageApis({
      subject: {
        tenantId: "main",
        billingAccountId: "billing-main",
        accountType: "personal",
        accountName: "Personal account",
        canRecharge: false,
      },
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Personal account/)).toBeInTheDocument();
    const rechargeButton = screen.getByRole("button", { name: "Recharge now" });
    expect(rechargeButton).toBeDisabled();
    fireEvent.click(rechargeButton);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("rejects a personal billing account returned for an enterprise workspace", async () => {
    tenantContextMock.value = {
      currentTenant: { id: "enterprise-1", name: "Acme Ltd", role: "owner", type: "enterprise" },
      tenants: [],
      loading: false,
      error: null,
    };
    mockCreditsPageApis({
      subject: {
        tenantId: "enterprise-1",
        billingAccountId: "billing-personal-1",
        accountType: "personal",
        accountName: "Wrong personal account",
        canRecharge: true,
      },
    });

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Account confirmation unavailable/)).toBeInTheDocument();
    expect(screen.queryByText(/Wrong personal account/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recharge now" })).toBeDisabled();
  });

  it("creates a recharge order with the explicit current tenant", async () => {
    vi.mocked(api.post).mockResolvedValue({ payUrl: "" } as never);
    vi.spyOn(window, "alert").mockImplementation(() => undefined);

    render(
      <MemoryRouter>
        <CreditsPage />
      </MemoryRouter>,
    );

    const agreement = await screen.findByRole("checkbox");
    fireEvent.click(agreement);
    const rechargeButton = screen.getByRole("button", { name: "Recharge now" });
    await waitFor(() => expect(rechargeButton).toBeEnabled());
    fireEvent.click(rechargeButton);

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        "/payment/create",
        expect.objectContaining({ orderType: "RECHARGE" }),
        { tenantId: "main" },
      );
    });
  });
});

describe("credits page recharge tiers", () => {
  it("keeps backend configured tiers below the custom amount minimum", () => {
    expect(isRechargeTierCentsInRange(200)).toBe(true);
  });

  it("rejects invalid or above-limit configured tiers", () => {
    expect(isRechargeTierCentsInRange(0)).toBe(false);
    expect(isRechargeTierCentsInRange(2_500_001)).toBe(false);
  });

  it("allows above-limit configured tiers when maximum is disabled", () => {
    expect(isRechargeTierCentsInRange(2_500_001, { hasMaximum: false })).toBe(true);
  });

  it("uses Alipay for domestic recharge and Stripe otherwise", () => {
    expect(resolveRechargeChannel(true)).toBe("ALIPAY");
    expect(resolveRechargeChannel(false)).toBe("STRIPE");
  });

  it("keeps custom recharge input to whole amount digits", () => {
    expect(normalizeCustomRechargeAmountInput("12.50")).toBe("");
    expect(normalizeCustomRechargeAmountInput("12.50", "12")).toBe("12");
    expect(normalizeCustomRechargeAmountInput("1e3")).toBe("");
    expect(parseCustomRechargeAmount("12")).toBe(12);
    expect(parseCustomRechargeAmount("12.5")).toBeNull();
    expect(parseCustomRechargeAmount("0")).toBeNull();
  });
});
