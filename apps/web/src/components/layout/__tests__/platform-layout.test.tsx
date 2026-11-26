import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tenant } from "@ruidong/shared";

import { PlatformLayout } from "../platform-layout";

const mocks = vi.hoisted(() => ({
  currentTenant: null as Tenant | null,
  tenants: [] as Tenant[],
  switchTenant: vi.fn(async () => undefined),
  refreshTenants: vi.fn(async () => undefined),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh", resolvedLanguage: "zh" },
  }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "user-1", nickname: "个人账户", email: "user@example.com" },
    logout: vi.fn(),
    updateProfile: vi.fn(),
  }),
}));

vi.mock("@/features/tenant/tenant-context", () => ({
  TenantProvider: ({ children }: { children: React.ReactNode }) => children,
  useTenantContext: () => ({
    currentTenant: mocks.currentTenant,
    tenants: mocks.tenants,
    loading: false,
    error: null,
    switchTenant: mocks.switchTenant,
    refreshTenants: mocks.refreshTenants,
    createTenant: vi.fn(),
  }),
}));

vi.mock("@/components/raytone/raytone-navigation", () => ({
  RaytoneNavigation: ({ rightContent }: { rightContent: React.ReactNode }) => <>{rightContent}</>,
}));
vi.mock("@/components/raytone/raytone-footer", () => ({ RaytoneFooter: () => null }));
vi.mock("@/components/layout/realname-banner", () => ({ RealnameBanner: () => null }));
vi.mock("@/components/layout/console-sidebar", () => ({ ConsoleSidebar: () => null }));
vi.mock("@/components/layout/token-plan-sidebar", () => ({ TokenPlanSidebar: () => null }));
vi.mock("@/features/subscription/token-plan-context", () => ({
  TokenPlanProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/features/announcements/announcement-context", () => ({
  AnnouncementProvider: ({ children }: { children: React.ReactNode }) => children,
  useAnnouncements: () => ({
    items: [],
    unreadCount: 0,
    banner: null,
    loading: false,
    error: null,
    refresh: vi.fn(),
    openDetail: vi.fn(),
    closeDetail: vi.fn(),
    active: null,
    markAllRead: vi.fn(),
    dismissBanner: vi.fn(),
  }),
}));
vi.mock("@/features/announcements/announcement-bell", () => ({ AnnouncementBell: () => null }));
vi.mock("@/features/announcements/announcement-banner", () => ({ AnnouncementBanner: () => null }));
vi.mock("@/features/announcements/announcement-detail-dialog", () => ({ AnnouncementDetailDialog: () => null }));

function tenant(id: string, name: string, type: Tenant["type"]): Tenant {
  return {
    id,
    name,
    slug: id,
    type,
    status: "active",
    ownerUserId: "user-1",
    role: "owner",
    memberStatus: "active",
    createdAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-10T00:00:00.000Z",
    products: [],
  };
}

function renderLayout(pathname: string) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <Routes>
        <Route path="*" element={<PlatformLayout />}>
          <Route path="*" element={<div>page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("PlatformLayout account navigation", () => {
  const personal = tenant("personal-1", "个人账户", "personal");
  const enterprise = tenant("enterprise-1", "测试企业", "enterprise");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentTenant = personal;
    mocks.tenants = [personal, enterprise];
  });

  it("does not render the TokenPlan header tab for an enterprise account", () => {
    mocks.currentTenant = enterprise;
    renderLayout("/activity");

    expect(screen.queryByRole("tab", { name: "nav.tokenPlan" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "nav.console" })).toBeInTheDocument();
  });

  it("redirects a TokenPlan page to the API default while switching to enterprise", async () => {
    renderLayout("/subscription/vendor/purchased");
    fireEvent.click(screen.getByRole("button", { name: "account.menu" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /测试企业/ }));

    await waitFor(() => {
      expect(mocks.switchTenant).toHaveBeenCalledWith("enterprise-1", {
        replacePath: "/activity",
      });
    });
  });

  it("keeps the existing page while switching to enterprise outside TokenPlan", async () => {
    renderLayout("/api-keys");
    fireEvent.click(screen.getByRole("button", { name: "account.menu" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /测试企业/ }));

    await waitFor(() => {
      expect(mocks.switchTenant).toHaveBeenCalledWith("enterprise-1", {
        replacePath: null,
      });
    });
  });
});
