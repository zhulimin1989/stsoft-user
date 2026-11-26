import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VerificationPage } from "../verification";
import {
  getEnterpriseStatus,
  submitVerification,
  uploadEnterpriseLicense,
  type VerificationItem,
} from "@/lib/verification";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/auth/auth-config", () => ({
  getAuthConfig: () => ({
    realnameMode: "fake",
    showLogto: true,
  }),
}));

const tenantContextMock = vi.hoisted(() => ({
  value: {
    currentTenant: {
      id: "personal-1",
      name: "15117998005",
      role: "owner",
      type: "personal",
      status: "active",
      memberStatus: "active",
      ownerUserId: "user-1",
    },
    tenants: [],
    loading: false,
    error: null,
  },
}));

vi.mock("@/features/tenant/tenant-context", () => ({
  useOptionalTenantContext: () => tenantContextMock.value,
}));

type RealnameStatusMockValue = {
  loading: boolean;
  required: boolean;
  verified: boolean;
  inheritedFromEnterprise?: boolean;
  managedByEnterpriseOwner?: boolean;
  items: VerificationItem[];
};

const realnameStatusMock = vi.hoisted((): { value: RealnameStatusMockValue } => ({
  value: {
    loading: false,
    required: true,
    verified: false,
    items: [
      {
        type: "ENTERPRISE",
        status: "VERIFIED",
        verifiedAt: "2026-07-07T00:00:00.000Z",
        enterpriseName: "北京示例科技有限公司",
        uscc: "91110108MA00XXXXXX",
      },
    ],
  },
}));
const refreshRealnameStatusMock = vi.hoisted(() => vi.fn());

vi.mock("@/features/verification/use-realname-status", () => ({
  invalidateRealnameStatus: vi.fn(),
  useRealnameStatus: () => ({
    ...realnameStatusMock.value,
    refresh: refreshRealnameStatusMock,
  }),
}));

vi.mock("@/lib/verification", async () => {
  const actual = await vi.importActual<typeof import("@/lib/verification")>("@/lib/verification");
  return {
    ...actual,
    getEnterpriseStatus: vi.fn(),
    retryEnterpriseProvisioning: vi.fn(),
    submitEnterprisePayment: vi.fn(),
    submitVerification: vi.fn(),
    uploadEnterpriseLicense: vi.fn(),
  };
});

describe("VerificationPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenantContextMock.value = {
      currentTenant: {
        id: "personal-1",
        name: "15117998005",
        role: "owner",
        type: "personal",
        status: "active",
        memberStatus: "active",
        ownerUserId: "user-1",
      },
      tenants: [],
      loading: false,
      error: null,
    };
    realnameStatusMock.value = {
      loading: false,
      required: true,
      verified: false,
      items: [
        {
          type: "ENTERPRISE",
          status: "VERIFIED",
          verifiedAt: "2026-07-07T00:00:00.000Z",
          enterpriseName: "北京示例科技有限公司",
          uscc: "91110108MA00XXXXXX",
        },
      ],
    };
    refreshRealnameStatusMock.mockResolvedValue(undefined);
    vi.mocked(uploadEnterpriseLicense).mockResolvedValue({ licenseFileId: "license-file-1" });
    vi.mocked(submitVerification).mockResolvedValue({
      verified: true,
      type: "ENTERPRISE",
    });
    vi.mocked(getEnterpriseStatus).mockResolvedValue({
      verificationStatus: "VERIFIED",
      provisioningStatus: "NONE",
      verificationBadgeStatus: "VERIFYING",
      displayStatus: "企业资料已提交，请完成对公转账",
      retryable: false,
      tenantId: null,
      billingAccountId: null,
      lastError: null,
      needsTenantSwitch: false,
      reviewStatus: "AWAITING_PAYMENT",
      rejectCategory: null,
      rejectReason: null,
      applicationNo: "EVR-20260707-ABCDEF",
      paymentAmount: null,
      paymentSubmittedAt: null,
      corpTransfer: null,
    });
  });

  it("keeps personal verification and submitted enterprise verification in separate tabs", async () => {
    render(
      <MemoryRouter>
        <VerificationPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "verification.tabPersonal" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "verification.tabEnterprise" })).toBeInTheDocument();
    expect(screen.getByLabelText("verification.realName")).toBeInTheDocument();
    expect(screen.getByLabelText("verification.idCard")).toBeInTheDocument();
    expect(screen.queryByLabelText("verification.enterpriseName")).not.toBeInTheDocument();
    expect(screen.queryByText("北京示例****有限公司")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "verification.tabEnterprise" }));

    expect(screen.queryByLabelText("verification.realName")).not.toBeInTheDocument();
    expect(screen.getAllByText("profile.verification.enterprisePending").length).toBeGreaterThan(0);
    expect(screen.getByText("北京示例****有限公司")).toBeInTheDocument();
    expect(screen.getByText("91110108********")).toBeInTheDocument();
    expect(await screen.findByText("企业资料已提交，请完成对公转账")).toBeInTheDocument();
  });

  it("hides unverified hint when personal verification is complete", () => {
    realnameStatusMock.value = {
      loading: false,
      required: true,
      verified: true,
      items: [
        {
          type: "PERSONAL",
          status: "VERIFIED",
          verifiedAt: "2026-07-07T00:00:00.000Z",
          realNameMasked: "张*",
          idCardMasked: "110101********1234",
        },
      ],
    };

    render(
      <MemoryRouter>
        <VerificationPage />
      </MemoryRouter>,
    );

    expect(screen.queryByText("profile.verification.unverifiedHint")).not.toBeInTheDocument();
    expect(screen.getByText("profile.verification.verified")).toBeInTheDocument();
    expect(screen.getByText("张*")).toBeInTheDocument();
  });

  it("shows inherited enterprise verification to members without rendering an enterprise form", async () => {
    tenantContextMock.value = {
      currentTenant: {
        id: "enterprise-1",
        name: "北京示例科技有限公司",
        role: "member",
        type: "enterprise",
        status: "active",
        memberStatus: "active",
        ownerUserId: "owner-1",
      },
      tenants: [],
      loading: false,
      error: null,
    };
    realnameStatusMock.value = {
      loading: false,
      required: true,
      verified: true,
      inheritedFromEnterprise: true,
      managedByEnterpriseOwner: true,
      items: [
        {
          type: "ENTERPRISE",
          status: "VERIFIED",
          verifiedAt: "2026-07-01T00:00:00.000Z",
          enterpriseName: "其他企业有限公司",
          uscc: "91110000OTHER000001",
        },
      ],
    };

    render(
      <MemoryRouter>
        <VerificationPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("profile.verification.inheritedHint")).toBeInTheDocument();
    expect(screen.getByText("北京示例科技有限公司")).toBeInTheDocument();
    expect(screen.queryByText(/其他企业/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("verification.enterpriseName")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "verification.enterpriseSubmit" }),
    ).not.toBeInTheDocument();
    expect(getEnterpriseStatus).not.toHaveBeenCalled();
  });

  it("keeps pending enterprise verification owner-managed without showing a member form", async () => {
    tenantContextMock.value = {
      currentTenant: {
        id: "enterprise-1",
        name: "北京示例科技有限公司",
        role: "member",
        type: "enterprise",
        status: "active",
        memberStatus: "active",
        ownerUserId: "owner-1",
      },
      tenants: [],
      loading: false,
      error: null,
    };
    realnameStatusMock.value = {
      loading: false,
      required: true,
      verified: false,
      inheritedFromEnterprise: false,
      managedByEnterpriseOwner: true,
      items: [],
    };

    render(
      <MemoryRouter>
        <VerificationPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("profile.verification.managedPendingHint")).toBeInTheDocument();
    expect(screen.queryByLabelText("verification.enterpriseName")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "verification.enterpriseSubmit" }),
    ).not.toBeInTheDocument();
    expect(getEnterpriseStatus).not.toHaveBeenCalled();
  });

  it("refreshes verification and enterprise status after enterprise submit succeeds", async () => {
    realnameStatusMock.value = {
      loading: false,
      required: true,
      verified: false,
      items: [],
    };

    const { container } = render(
      <MemoryRouter>
        <VerificationPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "verification.tabEnterprise" }));
    fireEvent.change(screen.getByLabelText("verification.enterpriseName"), {
      target: { value: "北京示例科技有限公司" },
    });
    fireEvent.change(screen.getByLabelText("verification.uscc"), {
      target: { value: "91110108MA00XXXXXX" },
    });
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!fileInput) throw new Error("file input not found");
    fireEvent.change(fileInput, {
      target: {
        files: [new File(["license"], "license.png", { type: "image/png" })],
      },
    });
    expect(await screen.findByText("verification.licenseUploaded: license.png")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "verification.enterpriseSubmit" }));

    await waitFor(() => expect(refreshRealnameStatusMock).toHaveBeenCalledTimes(1));
    expect(submitVerification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ENTERPRISE",
        enterpriseName: "北京示例科技有限公司",
        uscc: "91110108MA00XXXXXX",
        licenseFileId: "license-file-1",
      }),
    );
    expect(getEnterpriseStatus).toHaveBeenCalled();
  });

  it("shows rejected enterprise badge after enterprise review is rejected", async () => {
    vi.mocked(getEnterpriseStatus).mockResolvedValue({
      verificationStatus: "VERIFIED",
      provisioningStatus: "NONE",
      verificationBadgeStatus: "VERIFYING",
      displayStatus: "未通过：打款信息有误，请重新提交打款金额",
      retryable: false,
      tenantId: null,
      billingAccountId: null,
      lastError: null,
      needsTenantSwitch: false,
      reviewStatus: "REJECTED",
      rejectCategory: "payment_proof",
      rejectReason: "123",
      applicationNo: "EVR-20260707-ABCDEF",
      paymentAmount: "1",
      paymentSubmittedAt: "2026-07-07T00:00:00.000Z",
      corpTransfer: null,
    });

    render(
      <MemoryRouter>
        <VerificationPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "verification.tabEnterprise" }));

    expect(await screen.findByText("未通过：打款信息有误，请重新提交打款金额")).toBeInTheDocument();
    expect(screen.getAllByText("profile.verification.enterpriseRejected").length).toBeGreaterThan(0);
  });
});
