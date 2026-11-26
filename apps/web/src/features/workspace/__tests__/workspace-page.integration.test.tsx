import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import WorkspacePage from "@/features/dashboard/pages/workspace";
import { api } from "@/lib/api-client";

vi.mock("@/lib/api-client");
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "u1",
      email: "test@example.com",
      phone: null,
      nickname: "测试",
      avatar: null,
      role: "USER",
      isActive: true,
      createdAt: "2026-04-01T00:00:00Z",
      updatedAt: "2026-04-01T00:00:00Z",
    },
    loading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

interface FullMockOverrides {
  balance?: unknown;
  keys?: unknown;
  calls?: unknown;
}

const fullMock = (overrides: FullMockOverrides = {}) => {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/billing/balance")
      return (
        overrides.balance ?? {
          balanceCents: 23158,
          rechargedCents: 20000,
          giftedCents: 3158,
        }
      );
    if (path.startsWith("/apikeys"))
      return (
        overrides.keys ?? [
          {
            id: "1",
            name: "Default",
            prefix: "sk-...abcd",
            lastUsedAt: null,
            createdAt: "2026-04-01",
          },
        ]
      );
    if (path === "/billing/products")
      return [
        {
          id: "prod-payg",
          name: "PAYG API",
          slug: "payg",
          billingMode: "PAY_AS_YOU_GO",
          isActive: true,
          sortOrder: 1,
        },
      ];
    if (path.startsWith("/billing/token-usage"))
      return {
        items: overrides.calls ?? [
          {
            id: "api-usage-1",
            source: "api_key",
            apiKeyId: "1",
            model: "glm-4-flash",
            promptTokens: 300,
            completionTokens: 500,
            totalTokens: 800,
            costCents: 10,
            createdAt: "2026-05-05T08:00:00Z",
          },
          {
            id: "saas-usage-1",
            source: "saas",
            apiKeyId: null,
            model: "glm-5.1",
            promptTokens: 300,
            completionTokens: 500,
            totalTokens: 800,
            costCents: null,
            createdAt: "2026-05-05T08:00:00Z",
          },
        ],
      };
    throw new Error(`unmatched ${path}`);
  });
};

describe("WorkspacePage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  it("老用户 → 渲染账户概览数据区", async () => {
    fullMock();
    render(
      <MemoryRouter>
        <WorkspacePage />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getByText("$231.58")).toBeInTheDocument(),
    );
    expect(screen.getAllByText("Credits").length).toBeGreaterThan(0);
    expect(screen.getByText("Spend")).toBeInTheDocument();
    expect(screen.getByText("Requests")).toBeInTheDocument();
    expect(screen.getByText("Active keys")).toBeInTheDocument();
    expect(screen.getByText("Top models")).toBeInTheDocument();
    expect(screen.getByText("Recent calls")).toBeInTheDocument();
    expect(screen.getByText("Buy credits")).toBeInTheDocument();
    expect(screen.getAllByText("glm-4-flash").length).toBeGreaterThan(0);
    expect(screen.queryByText("glm-5.1")).not.toBeInTheDocument();
    expect(screen.queryByText("SaaS")).not.toBeInTheDocument();
    expect(screen.queryByText("Base URL")).not.toBeInTheDocument();
  });

  it("新用户（balance=0 + keys=[]） → 工作台展示创建 Key 和购买额度入口", async () => {
    fullMock({
      balance: { balanceCents: 0, rechargedCents: 0, giftedCents: 0 },
      keys: [],
      calls: [],
    });
    render(
      <MemoryRouter>
        <WorkspacePage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByText("$0.00").length).toBeGreaterThan(0));
    expect(screen.getByText("Buy credits before gateway calls")).toBeInTheDocument();
    expect(screen.getByText("Create a key first")).toBeInTheDocument();
    expect(screen.getByText("No model usage yet.")).toBeInTheDocument();
    expect(screen.getByText("No API calls yet.")).toBeInTheDocument();
  });

  it("balance 接口失败 → 额度卡显错误，其他正常", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/billing/balance") throw new Error("503");
      if (path.startsWith("/apikeys"))
        return [
          {
            id: "1",
            name: "K",
            prefix: "sk-...x",
            lastUsedAt: null,
            createdAt: "2026-04-01",
          },
        ];
      if (path === "/billing/products")
        return [
          {
            id: "prod-payg",
            name: "PAYG API",
            slug: "payg",
            billingMode: "PAY_AS_YOU_GO",
            isActive: true,
            sortOrder: 1,
          },
        ];
      if (path.startsWith("/billing/token-usage"))
        return {
          items: [
            {
              id: "api-usage-1",
              source: "api_key",
              apiKeyId: "1",
              model: "glm-4-flash",
              promptTokens: 400,
              completionTokens: 600,
              totalTokens: 1000,
              costCents: 100,
              createdAt: "2026-05-05T08:00:00Z",
            },
          ],
        };
      return [] as never;
    });
    render(
      <MemoryRouter>
        <WorkspacePage />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getByText("Load failed")).toBeInTheDocument(),
    );
    expect(screen.getByText("1K tokens")).toBeInTheDocument();
  });

  it("加载中 → 骨架屏", () => {
    vi.mocked(api.get).mockImplementation(() => new Promise(() => {})); // 永不 resolve
    render(
      <MemoryRouter>
        <WorkspacePage />
      </MemoryRouter>,
    );
    expect(screen.getAllByText("Loading").length).toBeGreaterThan(0);
  });
});
