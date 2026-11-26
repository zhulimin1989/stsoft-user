import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CreditDetailsPage from "../credit-details";
import i18n from "@/i18n";
import { api } from "@/lib/api-client";

vi.mock("@/lib/api-client");
vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => true,
  getRuntimePlatformConfig: () => ({ currency: "CNY", defaultLanguage: "zh", region: "domestic" }),
}));
vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    listInvoiceablePurchases: vi.fn(),
    listAllApplications: vi.fn(),
    downloadPdf: vi.fn(),
    cancelApplication: vi.fn(),
  },
}));

function mockCreditDetailsApi() {
  vi.mocked(api.get).mockResolvedValue({
    credits: {
      items: [
        {
          id: "credit-1",
          source: "RECHARGE",
          status: "ACTIVE",
          amountCents: 100,
          remainingCents: 100,
          createdAt: "2026-06-19T02:08:38.000Z",
          expiresAt: "2027-06-19T02:08:38.000Z",
          orderId: "order-abcdef123456",
          grantId: "",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    },
    vouchers: {
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    },
  });
}

describe("CreditDetailsPage i18n", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockCreditDetailsApi();
    await i18n.changeLanguage("zh");
  });

  it("renders domestic credit detail table copy in Chinese", async () => {
    render(<CreditDetailsPage />);

    expect(await screen.findByRole("heading", { name: "充值明细" })).toBeInTheDocument();
    expect(await screen.findByText("发放时间")).toBeInTheDocument();
    expect(screen.getByText("来源")).toBeInTheDocument();
    expect(screen.getByText("发放金额")).toBeInTheDocument();
    expect(screen.getByText("剩余金额")).toBeInTheDocument();
    expect(screen.getByText("购买本金")).toBeInTheDocument();
    expect(screen.getByText("可用")).toBeInTheDocument();

    await waitFor(() => expect(screen.queryByText("Issued at")).not.toBeInTheDocument());
    expect(screen.queryByText("Credit principal")).not.toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });
});
