import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceApplication } from "@ruidong/shared";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import i18n from "@/i18n";
import { InvoiceApplicationDetailDialog } from "../invoice-application-detail-dialog";

vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    getApplicationDetail: vi.fn(),
    downloadPdf: vi.fn(),
  },
}));

const issuedApplication: InvoiceApplication = {
  id: "application-1",
  applicationNo: "IA202607180001",
  userId: "user-1",
  tenantId: "tenant-1",
  profileId: "profile-1",
  profileSnapshot: {
    invoiceType: "VAT_NORMAL",
    title: "测试企业",
    taxNo: "91310000TEST",
  },
  currency: "cny",
  subtotalCents: 10000,
  taxAmountCents: 0,
  totalCents: 10000,
  status: "ISSUED",
  issuingEntity: "国内主体",
  invoiceNumber: "CN-202607-001",
  issueDate: "2026-07-18T00:00:00.000Z",
  dueDate: "2026-08-17T00:00:00.000Z",
  issuedAt: "2026-07-18T00:00:00.000Z",
  pdfUrl: "invoices/user-1/application-1.pdf",
  ofdUrl: null,
  rejectReason: null,
  voidReason: null,
  failedReason: null,
  reviewedBy: "admin-1",
  reviewedAt: "2026-07-18T00:00:00.000Z",
  idempotencyKey: "invoice-application-1",
  createdAt: "2026-07-18T00:00:00.000Z",
  updatedAt: "2026-07-18T00:00:00.000Z",
  items: [],
};

describe("InvoiceApplicationDetailDialog", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("zh");
    vi.mocked(invoicesApi.getApplicationDetail).mockResolvedValue(issuedApplication);
  });

  it("国内发票详情不展示到期日", async () => {
    render(
      <InvoiceApplicationDetailDialog
        open
        applicationId={issuedApplication.id}
        onOpenChange={vi.fn()}
      />,
    );

    expect(await screen.findByText("开票日期")).toBeInTheDocument();
    expect(screen.queryByText("到期日")).not.toBeInTheDocument();
  });

  it("海外商业发票详情保留到期日", async () => {
    vi.mocked(invoicesApi.getApplicationDetail).mockResolvedValue({
      ...issuedApplication,
      profileSnapshot: {
        ...issuedApplication.profileSnapshot,
        invoiceType: "COMMERCIAL_HK",
      },
    });

    render(
      <InvoiceApplicationDetailDialog
        open
        applicationId={issuedApplication.id}
        onOpenChange={vi.fn()}
      />,
    );

    expect(await screen.findByText("到期日")).toBeInTheDocument();
  });
});
