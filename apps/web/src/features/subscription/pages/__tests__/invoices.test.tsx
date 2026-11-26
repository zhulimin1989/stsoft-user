import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceApplication } from "@ruidong/shared";
import i18n from "@/i18n";
import type { TokenPlanApi } from "../../token-plan-api";
import TokenPlanInvoicesPage from "../invoices";

let tokenPlanApi: TokenPlanApi;

vi.mock("@/features/auth/auth-config", () => ({
  getRuntimePlatformConfig: () => ({ currency: "CNY" }),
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

const application: InvoiceApplication = {
  id: "app-1",
  applicationNo: "INV-001",
  userId: "user-1",
  tenantId: "tenant-personal",
  profileId: "profile-1",
  profileSnapshot: {
    kind: "ENTERPRISE",
    invoiceType: "VAT_NORMAL",
    title: "软通动力",
    taxNo: "12313",
    recipientEmail: "domestic@example.com",
  },
  currency: "CNY",
  subtotalCents: 47700,
  taxAmountCents: 0,
  totalCents: 47700,
  status: "PENDING_REVIEW",
  issuingEntity: null,
  invoiceNumber: null,
  issueDate: null,
  dueDate: null,
  issuedAt: null,
  pdfUrl: null,
  ofdUrl: null,
  rejectReason: null,
  voidReason: null,
  failedReason: null,
  reviewedBy: null,
  reviewedAt: null,
  idempotencyKey: null,
  createdAt: "2026-07-04T21:29:00.000Z",
  updatedAt: "2026-07-04T21:29:00.000Z",
  items: [
    {
      id: "item-1",
      applicationId: "app-1",
      orderId: "order-1",
      principalCents: 47700,
      description: "TOKEN_PLAN",
      productName: "Token Plan Resale",
      serviceStart: null,
      serviceEnd: null,
      poNumber: null,
      createdAt: "2026-07-04T21:29:00.000Z",
    },
  ],
};

describe("TokenPlanInvoicesPage", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("zh");
    tokenPlanApi = {
      tenantId: "tenant-personal",
      invoices: {
        listAllApplications: vi.fn(async () => [application]),
        downloadPdf: vi.fn(),
        cancelApplication: vi.fn(),
        getApplicationDetail: vi.fn(),
      },
    } as unknown as TokenPlanApi;
  });

  it("shows TokenPlan invoice records only", async () => {
    render(<TokenPlanInvoicesPage />);

    expect(await screen.findByText("开票记录")).toBeInTheDocument();
    expect(screen.getByText("Token Plan Resale")).toBeInTheDocument();
    expect(screen.getByText("¥477.00")).toBeInTheDocument();
    expect(screen.getByText("待审核")).toBeInTheDocument();
    expect(screen.queryByText("订单与发票")).not.toBeInTheDocument();
    expect(screen.queryByText("申请开票")).not.toBeInTheDocument();
  });
});
