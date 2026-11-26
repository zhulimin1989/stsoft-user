import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserRole, type InvoiceProfile, type User } from "@ruidong/shared";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import { InvoiceProfileForm } from "../invoice-profile-form";
import i18n from "@/i18n";

let authEmail: string | null = "user@example.com";

vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => false,
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      email: authEmail,
      phone: null,
      nickname: "User",
      avatar: null,
      role: UserRole.USER,
      isActive: true,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    } satisfies Partial<User>,
  }),
}));

vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    createProfile: vi.fn(),
    updateProfile: vi.fn(),
  },
}));

function renderForm(initial?: InvoiceProfile | null) {
  render(<InvoiceProfileForm initial={initial} onSaved={vi.fn()} onCancel={vi.fn()} />);
}

describe("InvoiceProfileForm", () => {
  beforeEach(async () => {
    authEmail = "user@example.com";
    await i18n.changeLanguage("zh");
  });

  it("prefills the recipient email from the bound account email when creating a profile", () => {
    renderForm(null);

    expect(screen.getByLabelText(/^邮箱/)).toHaveValue("user@example.com");
  });

  it("leaves the recipient email empty when the account has no bound email", () => {
    authEmail = null;

    renderForm(null);

    expect(screen.getByLabelText(/^邮箱/)).toHaveValue("");
  });

  it("keeps the saved profile email when editing", () => {
    renderForm({
      id: "profile-1",
      userId: "user-1",
      tenantId: null,
      kind: "PERSONAL",
      invoiceType: "COMMERCIAL_HK",
      title: "Saved profile",
      taxNo: null,
      bankName: null,
      bankAccount: null,
      registeredAddress: null,
      registeredPhone: null,
      recipientName: null,
      recipientEmail: "billing@example.com",
      recipientPhone: null,
      recipientAddress: "Hong Kong",
      isDefault: true,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
      deletedAt: null,
    });

    expect(screen.getByLabelText(/^邮箱/)).toHaveValue("billing@example.com");
  });

  it("threads the explicit tenantId to createProfile (TokenPlan 个人 tenant 寻址)", async () => {
    vi.mocked(invoicesApi.createProfile).mockResolvedValue({ id: "profile-new" } as InvoiceProfile);
    render(
      <InvoiceProfileForm
        initial={null}
        tenantId="tenant-personal"
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(/姓名 \/ 公司名称/), { target: { value: "My title" } });
    fireEvent.change(screen.getByLabelText(/账单地址/), { target: { value: "Hong Kong" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invoicesApi.createProfile).toHaveBeenCalledWith(
        expect.objectContaining({ title: "My title" }),
        "tenant-personal",
      );
    });
  });

  it("renders PERSONAL/ENTERPRISE radios and defaults new profiles to PERSONAL", () => {
    renderForm(null);

    expect(screen.getByRole("radio", { name: "个人" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "企业" })).not.toBeChecked();
  });

  it("submits ENTERPRISE kind after switching the overseas profile type", async () => {
    vi.mocked(invoicesApi.createProfile).mockResolvedValue({ id: "profile-new" } as InvoiceProfile);
    renderForm(null);

    fireEvent.click(screen.getByRole("radio", { name: "企业" }));
    fireEvent.change(screen.getByLabelText(/姓名 \/ 公司名称/), { target: { value: "Acme HK" } });
    fireEvent.change(screen.getByLabelText(/账单地址/), { target: { value: "Hong Kong" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invoicesApi.createProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "ENTERPRISE",
          invoiceType: "COMMERCIAL_HK",
          title: "Acme HK",
        }),
        undefined,
      );
    });
  });
});
