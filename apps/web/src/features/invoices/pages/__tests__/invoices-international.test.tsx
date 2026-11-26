import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceApplication, InvoiceApplicationStatus } from "@ruidong/shared";
import InternationalInvoicesPage from "../invoices-international";
import i18n from "@/i18n";
import { invoicesApi } from "@/features/billing/api/invoices-api";

vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    listAllApplications: vi.fn(),
    downloadPdf: vi.fn(),
  },
}));

function application(
  status: InvoiceApplicationStatus,
  overrides: Partial<InvoiceApplication> = {},
): InvoiceApplication {
  const id = overrides.id ?? `app-${status.toLowerCase()}`;
  return {
    id,
    applicationNo: `IA-${id}`,
    userId: "user-1",
    tenantId: null,
    profileId: null,
    profileSnapshot: {
      title: "Raytone HK",
      invoiceType: "COMMERCIAL_HK",
    },
    currency: "USD",
    subtotalCents: 179,
    taxAmountCents: 0,
    totalCents: 179,
    status,
    issuingEntity: status === "ISSUED" ? "102ISSHK" : null,
    invoiceNumber: status === "ISSUED" ? `INV-${id}` : null,
    issueDate: status === "ISSUED" ? "2026-06-30T00:00:00.000Z" : null,
    dueDate: status === "ISSUED" ? "2026-06-30T00:00:00.000Z" : null,
    issuedAt: status === "ISSUED" ? "2026-06-30T14:58:12.000Z" : null,
    pdfUrl: null,
    ofdUrl: null,
    rejectReason: null,
    voidReason: null,
    failedReason: status === "FAILED" ? "storage upload failed" : null,
    reviewedBy: null,
    reviewedAt: null,
    idempotencyKey: null,
    createdAt: "2026-06-30T14:58:12.000Z",
    updatedAt: "2026-06-30T14:58:12.000Z",
    items: [
      {
        id: `item-${id}`,
        applicationId: id,
        orderId: `order-${id}`,
        principalCents: 179,
        description: "RAYTONE_API",
        productName: null,
        serviceStart: null,
        serviceEnd: null,
        poNumber: null,
        createdAt: "2026-06-30T14:58:12.000Z",
      },
    ],
    ...overrides,
  };
}

describe("InternationalInvoicesPage", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("zh");
  });

  it("renders visible pdf state filters and row actions", async () => {
    vi.mocked(invoicesApi.listAllApplications).mockResolvedValue([
      application("ISSUED", {
        id: "downloadable",
        pdfUrl: "https://bucket.s3.amazonaws.com/invoices/downloadable.pdf",
      }),
      application("ISSUED", {
        id: "legacy",
        pdfUrl: "/storage/invoices/legacy.pdf",
      }),
      application("FAILED", { id: "failed" }),
      application("APPROVED_ISSUING", { id: "processing" }),
    ]);

    render(
      <MemoryRouter>
        <InternationalInvoicesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("PDF 状态")).toBeInTheDocument();
    expect(screen.getAllByText("PDF 已就绪").length).toBeGreaterThan(0);
    expect(screen.getAllByText("处理中").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "全部4" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "PDF 已就绪1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开票失败1" })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "下载 PDF" }).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "重试开票" })).not.toBeInTheDocument();
    });
  });
});
