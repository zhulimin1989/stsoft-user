import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AccountPage from "../account";
import { getEnterpriseStatus } from "@/lib/verification";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "member-1",
      email: "member@example.com",
      phone: "13800138000",
      nickname: "Enterprise Member",
    },
    updateProfile: vi.fn(),
  }),
}));

vi.mock("@/features/tenant/tenant-context", () => ({
  useTenantContext: () => ({
    currentTenant: {
      id: "enterprise-1",
      name: "北京示例科技有限公司",
      type: "enterprise",
      status: "active",
      role: "member",
      memberStatus: "active",
      ownerUserId: "owner-1",
    },
    refreshTenants: vi.fn(),
  }),
}));

vi.mock("@/features/verification/use-realname-status", () => ({
  useRealnameStatus: () => ({
    required: true,
    loading: false,
    verified: true,
    inheritedFromEnterprise: true,
    managedByEnterpriseOwner: true,
    enterpriseSubjectName: "北京示例科技有限公司",
    items: [
      {
        type: "ENTERPRISE",
        status: "VERIFIED",
        verifiedAt: "2026-07-01T00:00:00.000Z",
        enterpriseName: "其他企业有限公司",
        uscc: "91110000OTHER000001",
      },
    ],
    refresh: vi.fn(),
  }),
}));

vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => true,
  getAuthConfig: () => ({ provider: "logto" }),
}));

vi.mock("@/lib/verification", async () => {
  const actual = await vi.importActual<typeof import("@/lib/verification")>("@/lib/verification");
  return {
    ...actual,
    getEnterpriseStatus: vi.fn(),
  };
});

vi.mock("@/features/billing/components/account-invoice-profiles-panel", () => ({
  AccountInvoiceProfilesPanel: () => null,
}));

vi.mock("@/features/account/components/change-password-dialog", () => ({
  ChangePasswordDialog: () => null,
}));

vi.mock("@/features/account/components/change-phone-dialog", () => ({
  ChangePhoneDialog: () => null,
}));

vi.mock("@/features/account/components/change-email-dialog", () => ({
  ChangeEmailDialog: () => null,
}));

vi.mock("@/features/account/components/delete-account-dialog", () => ({
  DeleteAccountDialog: () => null,
}));

describe("AccountPage enterprise member verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows inherited enterprise verification without asking the member to verify", () => {
    render(
      <MemoryRouter>
        <AccountPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("profile.verification.inheritedHint")).toBeInTheDocument();
    expect(screen.getByText("北京示例科技有限公司")).toBeInTheDocument();
    expect(screen.queryByText(/其他企业/)).not.toBeInTheDocument();
    expect(screen.queryByText("profile.verification.goVerify")).not.toBeInTheDocument();
    expect(getEnterpriseStatus).not.toHaveBeenCalled();
  });
});
