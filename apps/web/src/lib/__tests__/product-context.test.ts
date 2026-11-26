import { afterEach, describe, expect, it, vi } from "vitest";

describe("resolveCurrentPaygProduct", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("loads public products without a tenant header", async () => {
    const product = {
      id: "payg-1",
      name: "PAYG",
      slug: "PAYG",
      billingMode: "PAY_AS_YOU_GO",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([product]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentPaygProduct } = await import("../product-context");

    await expect(resolveCurrentPaygProduct()).resolves.toEqual(product);
    expect(get).toHaveBeenCalledWith("/billing/products", {
      skipAuthRedirect: true,
      skipTenantHeader: true,
    });
  });

  it("retries product resolution after a transient failure", async () => {
    const product = {
      id: "payg-1",
      name: "PAYG",
      slug: "PAYG",
      billingMode: "PAY_AS_YOU_GO",
      isActive: true,
    };
    const get = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce([product]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentPaygProduct } = await import("../product-context");

    await expect(resolveCurrentPaygProduct()).resolves.toBeNull();
    await expect(resolveCurrentPaygProduct()).resolves.toEqual(product);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("does not guess a default when multiple PAYG products are active", async () => {
    const get = vi.fn().mockResolvedValue([
      {
        id: "payg-1",
        name: "PAYG",
        slug: "PAYG",
        billingMode: "PAY_AS_YOU_GO",
        isActive: true,
      },
      {
        id: "payg-2",
        name: "PAYG EU",
        slug: "payg-eu",
        billingMode: "PAY_AS_YOU_GO",
        isActive: true,
      },
    ]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentPaygProduct } = await import("../product-context");

    await expect(resolveCurrentPaygProduct()).resolves.toBeNull();
  });
});

describe("resolveCurrentTokenPlanResaleProduct", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("matches resale product slugs across token/coding plan naming and separators", async () => {
    const selfOperatedProduct = {
      id: "tokenplan-self",
      name: "Token Plan",
      slug: "Tokenplan",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "platform_model_package",
      isActive: true,
    };
    const resaleProduct = {
      id: "codingplan-resale",
      name: "CodingPlan resale",
      slug: "Codingplan-resale",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "provider_resale",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([selfOperatedProduct, resaleProduct]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentTokenPlanResaleProduct } = await import("../product-context");

    await expect(resolveCurrentTokenPlanResaleProduct()).resolves.toEqual(resaleProduct);
  });

  it("does not guess the self-operated product when no resale slug matches", async () => {
    const selfOperatedProduct = {
      id: "tokenplan-self",
      name: "Token Plan",
      slug: "Tokenplan",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "platform_model_package",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([selfOperatedProduct]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentTokenPlanResaleProduct } = await import("../product-context");

    await expect(resolveCurrentTokenPlanResaleProduct()).resolves.toBeNull();
  });

  it("can resolve a single provider-resale CodingPlan product by fulfillment mode", async () => {
    const resaleProduct = {
      id: "resale-custom",
      name: "GLM Resale",
      slug: "glm",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "provider_resale",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([resaleProduct]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentTokenPlanResaleProduct } = await import("../product-context");

    await expect(resolveCurrentTokenPlanResaleProduct()).resolves.toEqual(resaleProduct);
  });
});

describe("resolveCurrentTokenPlanProduct", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("does not guess the resale product when no self-operated slug matches", async () => {
    const resaleProduct = {
      id: "codingplan-resale",
      name: "CodingPlan resale",
      slug: "Codingplan-resale",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "provider_resale",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([resaleProduct]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentTokenPlanProduct } = await import("../product-context");

    await expect(resolveCurrentTokenPlanProduct()).resolves.toBeNull();
  });

  it("uses fulfillment mode instead of guessing the only active CODING_PLAN product", async () => {
    const resaleProduct = {
      id: "tokenplan-resale",
      name: "Token Plan",
      slug: "Tokenplan",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "provider_resale",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([resaleProduct]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentTokenPlanProduct } = await import("../product-context");

    await expect(resolveCurrentTokenPlanProduct()).resolves.toBeNull();
  });

  it("resolves the self-operated CodingPlan product by structured fulfillment mode", async () => {
    const selfOperatedProduct = {
      id: "tokenplan-self",
      name: "Token Plan",
      slug: "Tokenplan",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "platform_model_package",
      isActive: true,
    };
    const resaleProduct = {
      id: "tokenplan-resale",
      name: "Token Plan Resale",
      slug: "TokenplanResale",
      billingMode: "CODING_PLAN",
      fulfillmentMode: "provider_resale",
      isActive: true,
    };
    const get = vi.fn().mockResolvedValue([resaleProduct, selfOperatedProduct]);
    vi.doMock("@/lib/api-client", () => ({ api: { get } }));

    const { resolveCurrentTokenPlanProduct } = await import("../product-context");

    await expect(resolveCurrentTokenPlanProduct()).resolves.toEqual(selfOperatedProduct);
  });
});
