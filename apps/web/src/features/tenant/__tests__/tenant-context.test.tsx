import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserRole, type Tenant, type TenantContext, type User } from "@ruidong/shared";

import { TenantProvider, useTenantContext } from "../tenant-context";

const authMock = vi.hoisted(() => ({
  user: null as User | null,
}));
const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  setTenantId: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: authMock.user }),
}));

vi.mock("@/lib/api-client", () => ({
  api: apiMock,
}));

const user: User = {
  id: "user-1",
  email: null,
  phone: "13800138000",
  nickname: "Member",
  avatar: null,
  role: UserRole.USER,
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function tenant(id: string, name: string, type: Tenant["type"]): Tenant {
  return {
    id,
    name,
    slug: id,
    type,
    status: "active",
    ownerUserId: type === "personal" ? user.id : "enterprise-owner",
    role: type === "personal" ? "owner" : "member",
    memberStatus: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    products: [],
  };
}

function context(
  currentTenant: Tenant,
  tenants: Tenant[],
  contextUser: User = user,
): TenantContext {
  return { user: contextUser, currentTenant, tenants };
}

function ContextProbe() {
  const { currentTenant, tenants, loading } = useTenantContext();
  return (
    <div>
      <span data-testid="current-tenant">{currentTenant?.name ?? "none"}</span>
      <span data-testid="tenant-count">{tenants.length}</span>
      <span data-testid="tenant-loading">{loading ? "loading" : "ready"}</span>
    </div>
  );
}

function LoadingSensitiveForm() {
  const { loading } = useTenantContext();
  if (loading) return <span>form-loading</span>;
  return <input aria-label="enterprise-name" defaultValue="" />;
}

describe("TenantProvider external membership refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.user = user;
  });

  it("keeps the initial context load blocking until the current user's data is ready", async () => {
    const personal = tenant("personal-1", "Personal", "personal");
    let resolveInitialLoad!: (value: TenantContext) => void;
    const initialLoad = new Promise<TenantContext>((resolve) => {
      resolveInitialLoad = resolve;
    });
    apiMock.get.mockReturnValueOnce(initialLoad);

    render(
      <TenantProvider>
        <ContextProbe />
        <LoadingSensitiveForm />
      </TenantProvider>,
    );

    expect(screen.getByTestId("tenant-loading")).toHaveTextContent("loading");
    expect(screen.queryByLabelText("enterprise-name")).not.toBeInTheDocument();

    act(() => {
      resolveInitialLoad(context(personal, [personal]));
    });

    expect(await screen.findByLabelText("enterprise-name")).toBeInTheDocument();
    expect(screen.getByTestId("tenant-loading")).toHaveTextContent("ready");
  });

  it("reloads newly invited enterprises on focus and deduplicates concurrent refreshes", async () => {
    const personal = tenant("personal-1", "Personal", "personal");
    const enterprise = tenant("enterprise-1", "New Enterprise", "enterprise");
    apiMock.get.mockResolvedValueOnce(context(personal, [personal]));

    render(
      <TenantProvider>
        <ContextProbe />
        <LoadingSensitiveForm />
      </TenantProvider>,
    );

    expect(await screen.findByText("Personal")).toBeInTheDocument();
    expect(screen.getByTestId("tenant-count")).toHaveTextContent("1");
    fireEvent.change(screen.getByLabelText("enterprise-name"), {
      target: { value: "Preserved Enterprise Draft" },
    });

    let resolveRefresh!: (value: TenantContext) => void;
    const refreshResult = new Promise<TenantContext>((resolve) => {
      resolveRefresh = resolve;
    });
    apiMock.get.mockReturnValueOnce(refreshResult);

    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });

    expect(apiMock.get).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("tenant-loading")).toHaveTextContent("ready");
    expect(screen.getByLabelText("enterprise-name")).toHaveValue("Preserved Enterprise Draft");
    act(() => {
      resolveRefresh(context(personal, [personal, enterprise]));
    });

    await waitFor(() => {
      expect(screen.getByTestId("current-tenant")).toHaveTextContent("Personal");
      expect(screen.getByTestId("tenant-count")).toHaveTextContent("2");
    });
    expect(screen.getByLabelText("enterprise-name")).toHaveValue("Preserved Enterprise Draft");
    expect(apiMock.setTenantId).toHaveBeenLastCalledWith(personal.id);
  });

  it("reloads newly invited enterprises when the page becomes visible", async () => {
    const personal = tenant("personal-1", "Personal", "personal");
    const enterprise = tenant("enterprise-1", "New Enterprise", "enterprise");
    apiMock.get
      .mockResolvedValueOnce(context(personal, [personal]))
      .mockResolvedValueOnce(context(personal, [personal, enterprise]));

    render(
      <TenantProvider>
        <ContextProbe />
      </TenantProvider>,
    );

    expect(await screen.findByText("Personal")).toBeInTheDocument();
    expect(screen.getByTestId("tenant-count")).toHaveTextContent("1");

    const visibilityState = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => {
      expect(screen.getByTestId("tenant-count")).toHaveTextContent("2");
    });
    expect(apiMock.get).toHaveBeenCalledTimes(2);
    visibilityState.mockRestore();
  });

  it("does not let an earlier user's response overwrite the current user's tenants", async () => {
    const firstPersonal = tenant("personal-1", "First Personal", "personal");
    const secondUser: User = { ...user, id: "user-2", phone: "13900139000" };
    const secondPersonal = {
      ...tenant("personal-2", "Second Personal", "personal"),
      ownerUserId: secondUser.id,
    };
    let resolveFirstRefresh!: (value: TenantContext) => void;
    const firstRefresh = new Promise<TenantContext>((resolve) => {
      resolveFirstRefresh = resolve;
    });
    apiMock.get
      .mockReturnValueOnce(firstRefresh)
      .mockResolvedValueOnce(context(secondPersonal, [secondPersonal], secondUser));

    const rendered = render(
      <TenantProvider>
        <ContextProbe />
      </TenantProvider>,
    );
    expect(apiMock.get).toHaveBeenCalledTimes(1);

    authMock.user = secondUser;
    rendered.rerender(
      <TenantProvider>
        <ContextProbe />
      </TenantProvider>,
    );

    expect(await screen.findByText("Second Personal")).toBeInTheDocument();
    act(() => {
      resolveFirstRefresh(context(firstPersonal, [firstPersonal]));
    });

    await waitFor(() => {
      expect(screen.getByTestId("current-tenant")).toHaveTextContent("Second Personal");
    });
    expect(apiMock.setTenantId).toHaveBeenLastCalledWith(secondPersonal.id);
  });

  it("does not apply an in-flight refresh after the provider unmounts", async () => {
    const personal = tenant("personal-1", "Personal", "personal");
    let resolveRefresh!: (value: TenantContext) => void;
    const refreshResult = new Promise<TenantContext>((resolve) => {
      resolveRefresh = resolve;
    });
    apiMock.get.mockReturnValueOnce(refreshResult);

    const rendered = render(
      <TenantProvider>
        <ContextProbe />
      </TenantProvider>,
    );
    rendered.unmount();

    await act(async () => {
      resolveRefresh(context(personal, [personal]));
      await refreshResult;
    });
    expect(apiMock.setTenantId).not.toHaveBeenCalled();
  });
});
