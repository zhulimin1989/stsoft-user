import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoicesApi } from "@/features/billing/api/invoices-api";
import { api } from "@/lib/api-client";
import { createTokenPlanApi } from "../token-plan-api";

vi.mock("@/lib/api-client", () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/features/billing/api/invoices-api", () => ({
  invoicesApi: {
    listProfiles: vi.fn(),
    listInvoiceablePurchases: vi.fn(),
    listAllApplications: vi.fn(),
  },
}));

describe("createTokenPlanApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("scopes billing and payment requests to the TokenPlan tenant", async () => {
    const tokenPlanApi = createTokenPlanApi("tenant-personal");
    vi.mocked(api.get).mockResolvedValueOnce({});
    vi.mocked(api.post).mockResolvedValueOnce({ order: { id: "order-1" } });

    await tokenPlanApi.billing.getCurrentSubscription("prod-1");
    await tokenPlanApi.payment.createOrder({ orderType: "SUBSCRIPTION", productId: "prod-1" });

    expect(api.get).toHaveBeenCalledWith(
      "/billing/current-subscription?productId=prod-1",
      { tenantId: "tenant-personal" },
    );
    expect(api.post).toHaveBeenCalledWith(
      "/payment/create",
      { orderType: "SUBSCRIPTION", productId: "prod-1" },
      { tenantId: "tenant-personal" },
    );
  });

  it("scopes invoice helpers to the TokenPlan tenant", async () => {
    const tokenPlanApi = createTokenPlanApi("tenant-personal");
    vi.mocked(invoicesApi.listInvoiceablePurchases).mockResolvedValueOnce([]);
    vi.mocked(invoicesApi.listAllApplications).mockResolvedValueOnce([]);

    await tokenPlanApi.invoices.listInvoiceablePurchases({ description: "TOKEN_PLAN" });
    await tokenPlanApi.invoices.listAllApplications({ description: "TOKEN_PLAN" });

    expect(invoicesApi.listInvoiceablePurchases).toHaveBeenCalledWith(
      { description: "TOKEN_PLAN" },
      "tenant-personal",
    );
    expect(invoicesApi.listAllApplications).toHaveBeenCalledWith(
      { description: "TOKEN_PLAN" },
      "tenant-personal",
    );
  });
});
