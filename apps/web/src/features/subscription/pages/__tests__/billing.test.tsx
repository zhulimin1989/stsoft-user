import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceApplication, InvoiceProfile, InvoiceablePurchase, Order } from "@ruidong/shared";
import { OrderStatus, UserRole } from "@ruidong/shared";
import i18n from "@/i18n";
import type { TokenPlanApi } from "../../token-plan-api";
import TokenPlanBillingPage from "../billing";

let tokenPlanApi: TokenPlanApi;

vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => true,
  getAuthConfig: () => ({ provider: "logto" }),
  getRuntimePlatformConfig: () => ({ currency: "CNY" }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      email: "domestic@example.com",
      phone: null,
      nickname: "User",
      avatar: null,
      role: UserRole.USER,
      isActive: true,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    },
  }),
}));

vi.mock("../../token-plan-context", () => ({
  useTokenPlanContext: () => ({
    loading: false,
    error: null,
  }),
}));

vi.mock("../../token-plan-api", () => ({
  useTokenPlanApi: () => tokenPlanApi,
}));

vi.mock("@/lib/product-context", () => ({
  resolveCurrentTokenPlanProduct: vi.fn(async () => ({
    id: "product-tokenplan",
    name: "TokenPlan",
  })),
  resolveCurrentTokenPlanResaleProduct: vi.fn(async () => null),
}));

const order = {
  id: "order-1",
  userId: "user-1",
  tenantId: "tenant-personal",
  orderType: "SUBSCRIPTION",
  productId: "product-tokenplan",
  planId: null,
  boosterPackId: null,
  amountCents: 47700,
  billingPeriod: "yearly",
  status: OrderStatus.COMPLETED,
  channel: null,
  tradeNo: null,
  paidAt: "2026-07-01T00:00:00.000Z",
  refundedAt: null,
  refundReason: null,
  createdAt: "2026-07-01T00:00:00.000Z",
} as Order;

const purchase: InvoiceablePurchase = {
  orderId: "order-1",
  orderType: "SUBSCRIPTION",
  paidAt: "2026-07-01T00:00:00.000Z",
  paidAmountCents: 47700,
  bonusCents: 0,
  consumedPrincipalCents: 47700,
  occupiedInvoiceCents: 0,
  invoiceableCents: 47700,
  currency: "CNY",
  productId: "product-tokenplan",
  productName: "TokenPlan",
  description: "TOKEN_PLAN",
  status: "invoiceable",
};

const profile: InvoiceProfile = {
  id: "profile-1",
  userId: "user-1",
  tenantId: "tenant-personal",
  kind: "ENTERPRISE",
  invoiceType: "VAT_NORMAL",
  title: "软通动力",
  taxNo: "12313",
  bankName: null,
  bankAccount: null,
  registeredAddress: null,
  registeredPhone: null,
  recipientName: null,
  recipientEmail: "domestic@example.com",
  recipientPhone: null,
  recipientAddress: null,
  isDefault: true,
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: "2026-06-01T00:00:00.000Z",
  deletedAt: null,
};

describe("TokenPlanBillingPage", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("zh");
    tokenPlanApi = {
      tenantId: "tenant-personal",
      orders: {
        listAllSubscriptionOrders: vi.fn(async () => [order]),
      },
      invoices: {
        listAllApplications: vi.fn(async () => []),
        listInvoiceablePurchases: vi.fn(async () => [purchase]),
        listProfiles: vi.fn(async () => [profile]),
        updateProfile: vi.fn(async () => profile),
        createProfile: vi.fn(async () => profile),
        submitApplication: vi.fn(async () => ({ id: "app-1" }) as InvoiceApplication),
        downloadPdf: vi.fn(),
      },
    } as unknown as TokenPlanApi;
  });

  it("allows editing TokenPlan invoice information with the domestic invoice form rules", async () => {
    render(<TokenPlanBillingPage />);

    expect(await screen.findByRole("columnheader", { name: "日期" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "产品" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "有效期" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "总计" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "付款状态" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "模块" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "开票状态" })).not.toBeInTheDocument();
    expect(screen.getByText("1 年")).toBeInTheDocument();
    expect(screen.getByText("已支付")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "开发票" }));

    expect(await screen.findByDisplayValue("软通动力")).toBeInTheDocument();
    expect(screen.queryByText("信息将用于开具发票与发送电子发票，请仔细核对")).not.toBeInTheDocument();
    expect(screen.queryByText("本单可开金额")).not.toBeInTheDocument();
    expect(screen.queryByText("使用已有开票信息")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "企业" })).toBeChecked();
    expect(screen.getByText("发票类型")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "个人" }));

    expect(screen.queryByText("发票类型")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/纳税人识别号/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/发票抬头/), { target: { value: "个人用户" } });
    fireEvent.change(screen.getByLabelText(/发票接收邮箱/), { target: { value: "personal@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "提交" }));

    await waitFor(() => {
      expect(tokenPlanApi.invoices.updateProfile).toHaveBeenCalledWith(
        "profile-1",
        expect.objectContaining({
          kind: "PERSONAL",
          invoiceType: "VAT_NORMAL",
          title: "个人用户",
          taxNo: null,
          recipientEmail: "personal@example.com",
        }),
      );
      expect(tokenPlanApi.invoices.submitApplication).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "profile-1",
          items: [
            {
              orderId: "order-1",
              description: "TOKEN_PLAN",
              poNumber: null,
            },
          ],
        }),
      );
    });
  });

  it("allows a recently paid domestic TokenPlan order to apply when billing marks it invoiceable", async () => {
    const recentOrder = {
      ...order,
      status: OrderStatus.PAID,
      paidAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    } as Order;
    vi.mocked(tokenPlanApi.orders.listAllSubscriptionOrders).mockResolvedValueOnce([recentOrder]);
    vi.mocked(tokenPlanApi.invoices.listInvoiceablePurchases).mockResolvedValueOnce([
      {
        ...purchase,
        paidAt: recentOrder.paidAt,
        status: OrderStatus.PAID,
      },
    ]);

    render(<TokenPlanBillingPage />);

    fireEvent.click(await screen.findByRole("button", { name: "开发票" }));
    expect(await screen.findByDisplayValue("软通动力")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "提交" }));

    await waitFor(() => {
      expect(tokenPlanApi.invoices.submitApplication).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "profile-1",
          items: [
            {
              orderId: "order-1",
              description: "TOKEN_PLAN",
              poNumber: null,
            },
          ],
        }),
      );
    });
  });

  it("does not synthesize invoiceable context when billing returns no invoiceable purchase", async () => {
    const recentOrder = {
      ...order,
      status: OrderStatus.PAID,
      paidAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    } as Order;
    vi.mocked(tokenPlanApi.orders.listAllSubscriptionOrders).mockResolvedValueOnce([recentOrder]);
    vi.mocked(tokenPlanApi.invoices.listInvoiceablePurchases).mockResolvedValueOnce([]);

    render(<TokenPlanBillingPage />);

    await waitFor(() => {
      expect(tokenPlanApi.invoices.listInvoiceablePurchases).toHaveBeenCalled();
    });
    expect(screen.queryByRole("button", { name: "开发票" })).not.toBeInTheDocument();
  });
});
