import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  invalidateRealnameStatus,
  useRealnameStatus,
} from "../use-realname-status";
import { getVerificationStatus } from "@/lib/verification";

const authMock = vi.hoisted(() => ({
  user: { id: "member-1" },
}));

const tenantContextMock = vi.hoisted(() => ({
  value: {
    currentTenant: {
      id: "enterprise-1",
      type: "enterprise",
      status: "active",
      role: "member",
      memberStatus: "active",
      ownerUserId: "owner-1",
    },
    loading: false,
  },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => authMock,
}));

vi.mock("@/features/auth/auth-config", () => ({
  getAuthConfig: () => ({ showLogto: true }),
}));

vi.mock("@/features/tenant/tenant-context", () => ({
  useOptionalTenantContext: () => tenantContextMock.value,
}));

vi.mock("@/lib/verification", async () => {
  const actual = await vi.importActual<typeof import("@/lib/verification")>("@/lib/verification");
  return {
    ...actual,
    getVerificationStatus: vi.fn(),
  };
});

describe("useRealnameStatus tenant-aware verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateRealnameStatus();
    authMock.user = { id: "member-1" };
    tenantContextMock.value = {
      currentTenant: {
        id: "enterprise-1",
        type: "enterprise",
        status: "active",
        role: "member",
        memberStatus: "active",
        ownerUserId: "owner-1",
      },
      loading: false,
    };
    vi.mocked(getVerificationStatus).mockResolvedValue({
      items: [],
      enterpriseWorkspace: {
        tenantId: "enterprise-1",
        managedByOwner: true,
        verified: true,
        enterpriseName: "上海石棠科技有限公司",
      },
    });
  });

  it("inherits enterprise verification for a member without a personal record", async () => {
    const { result } = renderHook(() => useRealnameStatus());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.verified).toBe(true);
    expect(result.current.inheritedFromEnterprise).toBe(true);
    expect(result.current.managedByEnterpriseOwner).toBe(true);
    expect(result.current.enterpriseSubjectName).toBe("上海石棠科技有限公司");
    expect(getVerificationStatus).toHaveBeenCalledWith("enterprise-1");
  });

  it("keeps enterprise verification owner-managed without marking pending provisioning as verified", async () => {
    vi.mocked(getVerificationStatus).mockResolvedValue({
      items: [
        {
          type: "ENTERPRISE",
          status: "VERIFIED",
          verifiedAt: "2026-07-01T00:00:00.000Z",
          enterpriseName: "Other Enterprise",
        },
      ],
      enterpriseWorkspace: {
        tenantId: "enterprise-1",
        managedByOwner: true,
        verified: false,
      },
    });

    const { result } = renderHook(() => useRealnameStatus());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.verified).toBe(false);
    expect(result.current.inheritedFromEnterprise).toBe(false);
    expect(result.current.managedByEnterpriseOwner).toBe(true);
  });

  it("keeps the enterprise owner on the existing owner verification flow", async () => {
    authMock.user = { id: "owner-1" };
    tenantContextMock.value = {
      currentTenant: {
        id: "enterprise-1",
        type: "enterprise",
        status: "active",
        role: "owner",
        memberStatus: "active",
        ownerUserId: "owner-1",
      },
      loading: false,
    };
    vi.mocked(getVerificationStatus).mockResolvedValue({
      items: [],
      enterpriseWorkspace: null,
    });

    const { result } = renderHook(() => useRealnameStatus());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.verified).toBe(false);
    expect(result.current.inheritedFromEnterprise).toBe(false);
    expect(result.current.managedByEnterpriseOwner).toBe(false);
  });

  it("re-evaluates the scoped status after the same member switches to a personal workspace", async () => {
    const { result, rerender } = renderHook(() => useRealnameStatus());

    await waitFor(() => expect(result.current.inheritedFromEnterprise).toBe(true));

    vi.mocked(getVerificationStatus).mockResolvedValueOnce({
      items: [],
      enterpriseWorkspace: null,
    });
    tenantContextMock.value = {
      currentTenant: {
        id: "personal-1",
        type: "personal",
        status: "active",
        role: "owner",
        memberStatus: "active",
        ownerUserId: "member-1",
      },
      loading: false,
    };
    rerender();

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.verified).toBe(false);
    expect(result.current.inheritedFromEnterprise).toBe(false);
    expect(result.current.managedByEnterpriseOwner).toBe(false);
    expect(getVerificationStatus).toHaveBeenNthCalledWith(1, "enterprise-1");
    expect(getVerificationStatus).toHaveBeenNthCalledWith(2, "personal-1");
  });

  it("does not flash an unverified result while tenant context is loading", async () => {
    tenantContextMock.value = {
      currentTenant: {
        id: "personal-1",
        type: "personal",
        status: "active",
        role: "owner",
        memberStatus: "active",
        ownerUserId: "member-1",
      },
      loading: true,
    };

    const { result, rerender } = renderHook(() => useRealnameStatus());

    expect(result.current.loading).toBe(true);
    expect(result.current.verified).toBe(false);
    expect(getVerificationStatus).not.toHaveBeenCalled();

    vi.mocked(getVerificationStatus).mockResolvedValueOnce({
      items: [],
      enterpriseWorkspace: null,
    });
    tenantContextMock.value = {
      ...tenantContextMock.value,
      loading: false,
    };
    rerender();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(getVerificationStatus).toHaveBeenCalledWith("personal-1");
  });
});
