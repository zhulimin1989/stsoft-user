import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useWorkspaceData } from "../use-workspace-data";
import { api } from "@/lib/api-client";

vi.mock("@/lib/api-client");

describe("useWorkspaceData", () => {
  beforeEach(() => vi.resetAllMocks());

  it("全部成功 → loading=false, errors 全部 false", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/billing/balance")
        return { balanceCents: 23158, rechargedCents: 20000, giftedCents: 3158 };
      if (path.startsWith("/apikeys")) return [];
      if (path.startsWith("/billing/token-usage"))
        return {
          items: [
            {
              id: "api-1",
              source: "api_key",
              apiKeyId: "key-1",
              model: "claude-sonnet-4-6",
              promptTokens: 10,
              completionTokens: 20,
              totalTokens: 30,
              costCents: 1,
              createdAt: "2026-05-05T08:00:00Z",
            },
            {
              id: "saas-1",
              source: "saas",
              apiKeyId: null,
              model: "glm-5.1",
              promptTokens: 10,
              completionTokens: 20,
              totalTokens: 30,
              costCents: null,
              createdAt: "2026-05-05T08:00:00Z",
            },
          ],
        };
      throw new Error(`unexpected path ${path}`);
    });

    const { result } = renderHook(() => useWorkspaceData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.errors.balance).toBe(false);
    expect(result.current.errors.stats).toBe(false);
    expect(result.current.errors.keys).toBe(false);
    expect(result.current.errors.recentCalls).toBe(false);
    expect(result.current.balance?.balanceCents).toBe(23158);
    expect(result.current.stats?.totalRequests).toBe(1);
    expect(result.current.stats?.modelUsage).toEqual([
      { model: "claude-sonnet-4-6", tokens: 30 },
    ]);
  });

  it("balance 失败 → errors.balance=true，其他卡片仍渲染", async () => {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/billing/balance") throw new Error("503");
      return [] as any;
    });

    const { result } = renderHook(() => useWorkspaceData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.errors.balance).toBe(true);
    expect(result.current.balance).toBeNull();
  });

  it("全部 API 失败 → loading 仍翻 false, errors 全 true", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("network"));
    const { result } = renderHook(() => useWorkspaceData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.errors.balance).toBe(true);
    expect(result.current.errors.stats).toBe(true);
    expect(result.current.errors.keys).toBe(true);
    expect(result.current.errors.recentCalls).toBe(true);
    expect(result.current.balance).toBeNull();
    expect(result.current.stats).toBeNull();
    expect(result.current.keys).toEqual([]);
    expect(result.current.packs.length).toBeGreaterThan(0);
  });

  it("range=7d → token-usage 强制请求 API Key 来源", async () => {
    const calls: string[] = [];
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      calls.push(path);
      if (path === "/billing/balance")
        return { balanceCents: 0, rechargedCents: 0, giftedCents: 0 };
      if (path.startsWith("/billing/token-usage")) return { items: [] };
      return [] as any;
    });
    const { result } = renderHook(() => useWorkspaceData("7d"));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const usageCall = calls.find((path) => path.startsWith("/billing/token-usage?"));
    expect(usageCall).toBeTruthy();
    expect(usageCall).toContain("source=api_key");
    expect(usageCall).toContain("pageSize=100");
  });

  it("unmount 在 fetch 完成前 → 无 setState 警告", async () => {
    let resolveBalance: (v: any) => void = () => {};
    vi.mocked(api.get).mockImplementation((path: string) => {
      if (path === "/billing/balance")
        return new Promise((r) => {
          resolveBalance = r;
        });
      return Promise.resolve(
        path.startsWith("/apikeys")
          ? []
          : path.startsWith("/billing/token-usage")
            ? { items: [] }
          : ({} as any),
      );
    });
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const { unmount } = renderHook(() => useWorkspaceData());
    unmount();
    resolveBalance({ balanceCents: 1000, rechargedCents: 1000, giftedCents: 0 });
    // 等一个 microtask 让 cleanup 生效
    await new Promise((r) => setTimeout(r, 10));
    expect(consoleErrorSpy).not.toHaveBeenCalledWith(
      expect.stringMatching(/unmounted/i),
    );
    consoleErrorSpy.mockRestore();
  });
});
