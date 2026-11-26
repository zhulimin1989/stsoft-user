import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserRole, type InvoiceProfile, type User } from "@ruidong/shared";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import i18n from "@/i18n";
import { InvoiceProfileForm } from "../invoice-profile-form";

vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => true,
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
    } satisfies Partial<User>,
  }),
}));

vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    createProfile: vi.fn(),
    updateProfile: vi.fn(),
  },
}));

describe("InvoiceProfileForm domestic", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("zh");
  });

  it("uses the same personal profile fields as the invoice application form", async () => {
    vi.mocked(invoicesApi.createProfile).mockResolvedValue({ id: "profile-new" } as InvoiceProfile);

    render(<InvoiceProfileForm initial={null} onSaved={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByRole("radio", { name: "企业" })).toBeChecked();
    expect(screen.getByText("发票类型")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "个人" }));

    expect(screen.queryByText("发票类型")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/纳税人识别号/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/收件人/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/收件地址/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/发票抬头/), { target: { value: "个人用户" } });
    fireEvent.change(screen.getByLabelText(/发票接收邮箱/), { target: { value: "personal@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invoicesApi.createProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "PERSONAL",
          invoiceType: "VAT_NORMAL",
          title: "个人用户",
          taxNo: null,
          bankName: null,
          bankAccount: null,
          registeredAddress: null,
          registeredPhone: null,
          recipientEmail: "personal@example.com",
        }),
        undefined,
      );
    });
  });
});
