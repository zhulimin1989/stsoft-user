import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { api } from "@/lib/api-client";
import { sendSecuritySms } from "@/lib/auth";
import { toast } from "sonner";
import MembersPage from "../members";

vi.mock("@/lib/api-client");
vi.mock("@/lib/auth", () => ({
  sendSecuritySms: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const authConfigMock = vi.hoisted(() => ({ domestic: true, phoneInvites: true }));

vi.mock("@/features/auth/auth-config", () => ({
  isDomesticDeployment: () => authConfigMock.domestic,
  isPhoneMemberInviteEnabled: () =>
    authConfigMock.domestic && authConfigMock.phoneInvites,
}));

const tenantContextMock = vi.hoisted(() => ({
  currentTenant: {
    id: "enterprise-1",
    name: "Acme Ltd",
    slug: "acme",
    type: "enterprise",
    status: "active",
    ownerUserId: "owner-1",
    role: "owner",
    memberStatus: "active",
    enterpriseRootTenantId: "enterprise-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  refreshTenants: vi.fn(),
}));

vi.mock("@/features/tenant/tenant-context", () => ({
  useTenantContext: () => tenantContextMock,
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "owner-1",
      email: "owner@example.com",
      phone: "13800138000",
      nickname: "Current Admin",
    },
  }),
}));

const members = [
  {
    id: "membership-owner",
    userId: "owner-1",
    email: "owner@example.com",
    phone: "13800138000",
    nickname: "Current Admin",
    role: "owner",
    status: "active",
    joinedAt: "2026-01-01T00:00:00.000Z",
    lastActiveAt: null,
  },
  {
    id: "membership-target",
    userId: "employee-1",
    email: "employee@example.com",
    phone: "13900139000",
    nickname: "New Admin",
    role: "member",
    status: "active",
    joinedAt: "2026-02-01T00:00:00.000Z",
    lastActiveAt: null,
  },
  {
    id: "membership-inactive",
    userId: "employee-2",
    email: "inactive@example.com",
    phone: null,
    nickname: "Inactive Employee",
    role: "member",
    status: "inactive",
    joinedAt: "2026-03-01T00:00:00.000Z",
    lastActiveAt: null,
  },
];

function getInviteSubmitButton() {
  const buttons = screen.getAllByRole("button", { name: "Invite member" });
  return buttons[buttons.length - 1]!;
}

describe("MembersPage enterprise ownership transfer", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    authConfigMock.domestic = true;
    authConfigMock.phoneInvites = true;
    tenantContextMock.currentTenant.type = "enterprise";
    tenantContextMock.currentTenant.role = "owner";
    tenantContextMock.refreshTenants.mockResolvedValue(undefined);
    vi.mocked(api.get).mockResolvedValue(members);
    vi.mocked(api.post).mockResolvedValue(undefined);
    vi.mocked(sendSecuritySms).mockResolvedValue(undefined);
    await i18n.changeLanguage("en");
  });

  it("labels the domestic contact column as phone and email", async () => {
    await i18n.changeLanguage("zh");
    render(<MembersPage />);

    expect(
      await screen.findByRole("columnheader", { name: "手机号 / 邮箱" }),
    ).toBeInTheDocument();
  });

  it("only offers transfer from an enterprise owner to an active regular member", async () => {
    const view = render(<MembersPage />);

    expect(await screen.findByText("New Admin")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Transfer administrator role to New Admin",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "Transfer administrator role to Inactive Employee",
      }),
    ).not.toBeInTheDocument();

    tenantContextMock.currentTenant.role = "member";
    view.rerender(<MembersPage />);

    expect(
      screen.queryByRole("button", {
        name: "Transfer administrator role to New Admin",
      }),
    ).not.toBeInTheDocument();
  });

  it("verifies the current owner, transfers ownership, and refreshes tenant and member state", async () => {
    render(<MembersPage />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Transfer administrator role to New Admin",
      }),
    );

    expect(
      screen.getByRole("heading", { name: "Transfer enterprise administrator" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The employee keeps their personal platform account, phone number, and sign-in method while taking over this enterprise workspace.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The enterprise workspace, data, balance, API keys, and related IDs remain unchanged.",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/138\*\*\*\*8000/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Get code" }));
    await waitFor(() => {
      expect(sendSecuritySms).toHaveBeenCalledWith("transfer-enterprise-owner");
    });

    fireEvent.change(screen.getByLabelText("SMS verification code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm transfer" }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        "/members/membership-target/transfer-owner",
        { code: "123456" },
      );
    });
    await waitFor(() => {
      expect(tenantContextMock.refreshTenants).toHaveBeenCalledTimes(1);
      expect(api.get).toHaveBeenCalledTimes(2);
    });
    expect(toast.success).toHaveBeenCalledWith("Enterprise administrator transferred");
    expect(
      screen.queryByRole("heading", { name: "Transfer enterprise administrator" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the confirmation open when the transfer request is rejected", async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new Error("Verification code is invalid"));
    render(<MembersPage />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Transfer administrator role to New Admin",
      }),
    );
    fireEvent.change(screen.getByLabelText("SMS verification code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm transfer" }));

    expect(await screen.findByText("Verification code is invalid")).toBeInTheDocument();
    expect(tenantContextMock.refreshTenants).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Verification code is invalid");
  });

  it("defaults domestic invitations to phone and sends a phone-only payload", async () => {
    vi.mocked(api.post).mockResolvedValueOnce({
      member: {
        id: "invite-phone-1",
        userId: "",
        email: "",
        phone: "137****7000",
        nickname: "Invited by phone",
        role: "member",
        status: "pending",
        joinedAt: "2026-08-07T00:00:00.000Z",
        lastActiveAt: null,
      },
      accepted: false,
      requiresRegistration: true,
    });
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    expect(screen.getByRole("button", { name: "Phone" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByLabelText("Phone number *")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Existing platform accounts join immediately; otherwise the member joins automatically after registering with this phone number.",
      ),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Phone number *"), {
      target: { value: "13700137000" },
    });
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Invited by phone" },
    });
    fireEvent.click(getInviteSubmitButton());

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/members/invite", {
        phone: "13700137000",
        role: "member",
        displayName: "Invited by phone",
      });
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Invite saved. The user will join this workspace automatically after registering or completing a verified sign-in with that phone number.",
      { duration: 7000 },
    );
    expect(await screen.findByText("137****7000")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.queryByText("13700137000")).not.toBeInTheDocument();
  });

  it("lets domestic administrators switch to a backward-compatible email invitation", async () => {
    vi.mocked(api.post).mockResolvedValueOnce({
      member: {
        id: "invite-email-1",
        userId: "",
        email: "new.member@example.com",
        phone: null,
        nickname: "new.member",
        role: "member",
        status: "pending",
        joinedAt: "2026-08-07T00:00:00.000Z",
        lastActiveAt: null,
      },
      accepted: false,
      requiresRegistration: true,
    });
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    expect(screen.queryByLabelText("Phone number *")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email *"), {
      target: { value: "new.member@example.com" },
    });
    fireEvent.click(getInviteSubmitButton());

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/members/invite", {
        email: "new.member@example.com",
        role: "member",
        displayName: undefined,
      });
    });
  });

  it("shows distinct guidance when an unavailable existing account remains pending", async () => {
    vi.mocked(api.post).mockResolvedValueOnce({
      member: {
        id: "invite-existing-phone",
        userId: "",
        email: "",
        phone: "136****6000",
        nickname: "Existing account",
        role: "member",
        status: "pending",
        joinedAt: "2026-08-07T00:00:00.000Z",
        lastActiveAt: null,
      },
      accepted: false,
      requiresRegistration: false,
    });
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    fireEvent.change(screen.getByLabelText("Phone number *"), {
      target: { value: "13600136000" },
    });
    fireEvent.click(getInviteSubmitButton());

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "Invite saved. The account will join automatically after it becomes available and completes a verified sign-in.",
        { duration: 7000 },
      );
    });
  });

  it("keeps overseas deployments email-only", async () => {
    authConfigMock.domestic = false;
    vi.mocked(api.post).mockResolvedValueOnce({
      member: {
        id: "invite-overseas-1",
        userId: "existing-overseas-user",
        email: "overseas@example.com",
        phone: null,
        nickname: "Overseas User",
        role: "member",
        status: "active",
        joinedAt: "2026-08-07T00:00:00.000Z",
        lastActiveAt: null,
      },
      accepted: true,
      requiresRegistration: false,
    });
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    expect(screen.queryByRole("group", { name: "Invite by" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Phone number *")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email *"), {
      target: { value: "overseas@example.com" },
    });
    fireEvent.click(getInviteSubmitButton());

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/members/invite", {
        email: "overseas@example.com",
        role: "member",
        displayName: undefined,
      });
    });
  });

  it("keeps domestic deployments email-only until the server enables phone invitations", async () => {
    authConfigMock.phoneInvites = false;
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));

    expect(screen.queryByRole("group", { name: "Invite by" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Phone number *")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email *")).toBeInTheDocument();
  });

  it("blocks invalid mainland phone numbers before calling the API", async () => {
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    fireEvent.change(screen.getByLabelText("Phone number *"), {
      target: { value: "12000138000" },
    });
    fireEvent.click(getInviteSubmitButton());

    expect(api.post).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Enter a valid 11-digit mainland China phone number",
    );
  });

  it("renders the domestic invitation controls in Chinese", async () => {
    await i18n.changeLanguage("zh");
    render(<MembersPage />);

    fireEvent.click(await screen.findByRole("button", { name: "邀请成员" }));

    expect(screen.getByRole("group", { name: "邀请方式" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "手机号" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByLabelText("手机号 *")).toHaveAttribute("type", "tel");
  });

  it("shows masked phones and filters by the visible phone suffix", async () => {
    render(<MembersPage />);

    expect(await screen.findByText("139****9000")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Search name, masked phone, or email..."), {
      target: { value: "9000" },
    });

    expect(screen.getByText("New Admin")).toBeInTheDocument();
    expect(screen.queryByText("Current Admin")).not.toBeInTheDocument();
  });

  it("does not pretend a full phone search is exact when only masked values are available", async () => {
    render(<MembersPage />);

    expect(await screen.findByText("New Admin")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Search name, masked phone, or email..."), {
      target: { value: "13900139000" },
    });

    expect(screen.queryByText("New Admin")).not.toBeInTheDocument();
    expect(screen.getByText("No matching members")).toBeInTheDocument();
  });

  it("does not deduplicate different members whose masked phones collide", async () => {
    vi.mocked(api.get).mockResolvedValueOnce([
      ...members,
      {
        id: "invite-collision-a",
        userId: "",
        email: "",
        phone: "138****8000",
        nickname: "Collision A",
        role: "member",
        status: "pending",
        joinedAt: "2026-08-06T00:00:00.000Z",
        lastActiveAt: null,
      },
      {
        id: "invite-collision-b",
        userId: "",
        email: "",
        phone: "138****8000",
        nickname: "Collision B",
        role: "member",
        status: "pending",
        joinedAt: "2026-08-06T00:00:00.000Z",
        lastActiveAt: null,
      },
    ]);
    vi.mocked(api.post).mockResolvedValueOnce({
      member: {
        id: "invite-collision-a",
        userId: "",
        email: "",
        phone: "138****8000",
        nickname: "Collision A refreshed",
        role: "member",
        status: "pending",
        joinedAt: "2026-08-07T00:00:00.000Z",
        lastActiveAt: null,
      },
      accepted: false,
      requiresRegistration: true,
    });
    render(<MembersPage />);

    expect(await screen.findByText("Collision A")).toBeInTheDocument();
    expect(screen.getByText("Collision B")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Invite member" }));
    fireEvent.change(screen.getByLabelText("Phone number *"), {
      target: { value: "13899998000" },
    });
    fireEvent.click(getInviteSubmitButton());

    expect(await screen.findByText("Collision A refreshed")).toBeInTheDocument();
    expect(screen.getByText("Collision B")).toBeInTheDocument();
  });
});
