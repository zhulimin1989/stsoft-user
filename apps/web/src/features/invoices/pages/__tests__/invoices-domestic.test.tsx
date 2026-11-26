import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InvoiceApplication,
  InvoiceApplicationStatus,
  InvoiceProfile,
  InvoiceablePeriod,
} from "@ruidong/shared";
import DomesticInvoicesPage from "../invoices-domestic";
import { invoicesApi } from "@/features/billing/api/invoices-api";

vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    listProfiles: vi.fn(),
    listInvoiceablePeriods: vi.fn(),
    listAllApplications: vi.fn(),
    createProfile: vi.fn(),
    updateProfile: vi.fn(),
    submitPeriodApplication: vi.fn(),
    downloadPdf: vi.fn(),
  },
  randomIdempotencyKey: () => "inv-test",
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
      title: "睿动智能",
      invoiceType: "VAT_NORMAL",
    },
    currency: "CNY",
    subtotalCents: 37,
    taxAmountCents: 0,
    totalCents: 37,
    status,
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
    createdAt: "2026-06-30T14:58:12.000Z",
    updatedAt: "2026-06-30T14:58:12.000Z",
    items: [
      {
        id: `item-${id}`,
        applicationId: id,
        orderId: `order-${id}`,
        principalCents: 37,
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

const profile: InvoiceProfile = {
  id: "profile-1",
  userId: "user-1",
  tenantId: null,
  kind: "PERSONAL",
  invoiceType: "VAT_NORMAL",
  title: "睿动智能",
  taxNo: null,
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

const enterpriseProfile: InvoiceProfile = {
  ...profile,
  id: "profile-2",
  kind: "ENTERPRISE",
  invoiceType: "VAT_SPECIAL",
  title: "睿动研发测试中心",
  taxNo: "91310000TEST2026002",
  bankName: "睿动测试银行",
  bankAccount: "6222020202600909",
  registeredAddress: "上海市浦东新区测试路 88 号",
  registeredPhone: "021-60000000",
  recipientEmail: "finance@example.com",
  isDefault: false,
};

const period: InvoiceablePeriod = {
  period: "2026-06",
  serviceStart: "2026-06-01",
  serviceEnd: "2026-06-30",
  consumedPrincipalCents: 37,
  occupiedInvoiceCents: 0,
  invoiceableCents: 37,
  currency: "CNY",
  recordCount: 123,
  productName: null,
  status: "invoiceable",
};

describe("DomesticInvoicesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoicesApi.listProfiles).mockResolvedValue([profile]);
    vi.mocked(invoicesApi.listInvoiceablePeriods).mockResolvedValue([period]);
    vi.mocked(invoicesApi.listAllApplications).mockResolvedValue([]);
  });

  it("shows only invoice records on the home page", async () => {
    vi.mocked(invoicesApi.listAllApplications).mockResolvedValue([application("PENDING_REVIEW")]);

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(invoicesApi.listAllApplications).toHaveBeenCalledWith({ description: "RAYTONE_API" }));

    expect(screen.getByRole("button", { name: "管理发票信息" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开具发票" })).toBeInTheDocument();
    expect(screen.getByText("开票记录")).toBeInTheDocument();
    expect(await screen.findByText("IA-app-pending_review")).toBeInTheDocument();
    expect(screen.queryByText("剩余可开票金额")).not.toBeInTheDocument();
    expect(screen.queryByText("当前已开票金额")).not.toBeInTheDocument();
    expect(screen.queryByText("可申请账期")).not.toBeInTheDocument();
    expect(screen.queryByText("可开票账期")).not.toBeInTheDocument();
  });

  it("keeps non API invoice records out of the table", async () => {
    vi.mocked(invoicesApi.listAllApplications).mockResolvedValue([
      application("PENDING_REVIEW"),
      application("ISSUED", {
        id: "token-plan",
        applicationNo: "IA-token-plan",
        items: [
          {
            id: "item-token-plan",
            applicationId: "token-plan",
            orderId: "order-token-plan",
            principalCents: 100,
            description: "TOKEN_PLAN",
            productName: null,
            serviceStart: null,
            serviceEnd: null,
            poNumber: null,
            createdAt: "2026-06-30T14:58:12.000Z",
          },
        ],
      }),
    ]);

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("IA-app-pending_review")).toBeInTheDocument();
    expect(screen.queryByText("IA-token-plan")).not.toBeInTheDocument();
  });

  it("prefills saved invoice information and submits the selected bill", async () => {
    vi.mocked(invoicesApi.updateProfile).mockResolvedValue(profile);
    vi.mocked(invoicesApi.submitPeriodApplication).mockResolvedValue(application("PENDING_REVIEW"));

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "开具发票" }));
    expect(screen.getByText("选择可开票订单/账单")).toBeInTheDocument();
    expect(await screen.findByText("2026年6月")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByRole("heading", { name: "确认发票信息" })).toBeInTheDocument();
    expect(screen.getByLabelText("选择发票信息")).toHaveValue("profile-1");
    expect(screen.getByText("睿动智能")).toBeInTheDocument();
    expect(screen.getByText("domestic@example.com")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "提交申请" }));

    await waitFor(() => {
      expect(invoicesApi.updateProfile).toHaveBeenCalledWith(
        "profile-1",
        expect.objectContaining({
          title: "睿动智能",
          isDefault: true,
        }),
      );
      expect(invoicesApi.submitPeriodApplication).toHaveBeenCalledWith({
        profileId: "profile-1",
        period: "2026-06",
        idempotencyKey: "inv-test",
        description: "RAYTONE_API",
      });
    });
  });

  it("switches to another saved invoice profile without changing its default status", async () => {
    vi.mocked(invoicesApi.listProfiles).mockResolvedValue([profile, enterpriseProfile]);
    vi.mocked(invoicesApi.updateProfile).mockResolvedValue(enterpriseProfile);
    vi.mocked(invoicesApi.submitPeriodApplication).mockResolvedValue(application("PENDING_REVIEW"));

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "开具发票" }));
    await screen.findByText("2026年6月");
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    const profileSelect = screen.getByLabelText("选择发票信息");
    expect(profileSelect).toHaveValue("profile-1");
    fireEvent.change(profileSelect, { target: { value: "profile-2" } });

    expect(screen.getByText("企业 · 增值税专用发票")).toBeInTheDocument();
    expect(screen.getByText("睿动研发测试中心")).toBeInTheDocument();
    expect(screen.getByText("91310000TEST2026002")).toBeInTheDocument();
    expect(screen.getByText("finance@example.com")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "提交申请" }));

    await waitFor(() => {
      expect(invoicesApi.updateProfile).toHaveBeenCalledWith(
        "profile-2",
        expect.objectContaining({
          title: "睿动研发测试中心",
          isDefault: false,
        }),
      );
      expect(invoicesApi.submitPeriodApplication).toHaveBeenCalledWith({
        profileId: "profile-2",
        period: "2026-06",
        idempotencyKey: "inv-test",
        description: "RAYTONE_API",
      });
    });
  });

  it("shows the selected invoice profile details as static content", async () => {
    vi.mocked(invoicesApi.listProfiles).mockResolvedValue([profile, enterpriseProfile]);

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "开具发票" }));
    await screen.findByText("2026年6月");
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.change(screen.getByLabelText("选择发票信息"), { target: { value: "profile-2" } });

    expect(screen.getByText("企业 · 增值税专用发票")).toBeInTheDocument();
    expect(screen.getByText("睿动测试银行")).toBeInTheDocument();
    expect(screen.getByText("6222020202600909")).toBeInTheDocument();
    expect(screen.getByText("上海市浦东新区测试路 88 号")).toBeInTheDocument();
    expect(screen.getByText("021-60000000")).toBeInTheDocument();
    expect(screen.getByText("开户行")).toBeInTheDocument();
    expect(screen.getByText("银行账号")).toBeInTheDocument();
    expect(screen.getByText("注册地址")).toBeInTheDocument();
    expect(screen.getByText("注册电话")).toBeInTheDocument();
    expect(screen.getByText("发票接收邮箱")).toBeInTheDocument();
    expect(
      screen.getByText("以下信息仅供本次开票确认，暂不支持在此页面修改。如需调整，请点击上方“管理发票信息”。"),
    ).toBeInTheDocument();
    expect(screen.queryByText("接收人")).not.toBeInTheDocument();
    expect(screen.queryByText("接收电话")).not.toBeInTheDocument();
    expect(screen.queryByText("接收地址")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("选择发票信息"), { target: { value: "profile-1" } });

    expect(screen.getByText("domestic@example.com")).toBeInTheDocument();
    expect(screen.queryByText("睿动测试银行")).not.toBeInTheDocument();
  });

  it("shows missing static invoice profile fields as muted unfilled values", async () => {
    vi.mocked(invoicesApi.listProfiles).mockResolvedValue([{
      ...enterpriseProfile,
      bankName: null,
      bankAccount: "",
      registeredAddress: null,
      registeredPhone: "   ",
    }]);

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "开具发票" }));
    await screen.findByText("2026年6月");
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    for (const label of ["开户行", "银行账号", "注册地址", "注册电话"]) {
      const row = screen.getByText(label).parentElement;
      expect(row?.querySelector("dd")).toHaveTextContent("未填写");
      expect(row?.querySelector("dd")).toHaveClass("text-[#8B94A3]/60");
    }
    expect(screen.getAllByText("未填写")).toHaveLength(4);
    expect(screen.queryByText("-")).not.toBeInTheDocument();
  });

  it("reloads invoiceable periods when entering the apply flow", async () => {
    vi.mocked(invoicesApi.listInvoiceablePeriods)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([period]);

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(invoicesApi.listInvoiceablePeriods).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "开具发票" }));

    expect(await screen.findByText("2026年6月")).toBeInTheDocument();
    expect(invoicesApi.listInvoiceablePeriods).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("radio", { name: "选择 2026年6月" })).toBeChecked();
  });

  it("requires creating saved invoice information before continuing", async () => {
    vi.mocked(invoicesApi.listProfiles).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "开具发票" }));
    await screen.findByText("2026年6月");
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText("暂无已保存的发票信息")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增发票信息" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一步" })).toBeDisabled();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(invoicesApi.createProfile).not.toHaveBeenCalled();
  });

  it("shows personal invoice information without enterprise-only details", async () => {
    vi.mocked(invoicesApi.updateProfile).mockResolvedValue(profile);
    vi.mocked(invoicesApi.submitPeriodApplication).mockResolvedValue(application("PENDING_REVIEW"));

    render(
      <MemoryRouter>
        <DomesticInvoicesPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "开具发票" }));
    await screen.findByText("2026年6月");
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getAllByText("个人")).toHaveLength(2);
    expect(screen.getByText("睿动智能")).toBeInTheDocument();
    expect(screen.getByText("domestic@example.com")).toBeInTheDocument();
    expect(screen.queryByText("发票类型")).not.toBeInTheDocument();
    expect(screen.queryByText("纳税人识别号")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "提交申请" }));

    await waitFor(() => {
      expect(invoicesApi.updateProfile).toHaveBeenCalledWith(
        "profile-1",
        expect.objectContaining({
          kind: "PERSONAL",
          invoiceType: "VAT_NORMAL",
          title: "睿动智能",
          taxNo: null,
          recipientEmail: "domestic@example.com",
          isDefault: true,
        }),
      );
      expect(invoicesApi.submitPeriodApplication).toHaveBeenCalledWith({
        profileId: "profile-1",
        period: "2026-06",
        idempotencyKey: "inv-test",
        description: "RAYTONE_API",
      });
    });
  });
});
