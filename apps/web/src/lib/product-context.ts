import { api } from "@/lib/api-client";

export interface BillingProduct {
  id: string;
  name: string;
  slug: string;
  billingMode?: "SUBSCRIPTION" | "PAY_AS_YOU_GO" | "CODING_PLAN" | string;
  codingPlanFulfillmentMode?: "platform_model_package" | "provider_resale" | string | null;
  fulfillmentMode?: "platform_model_package" | "provider_resale" | string | null;
  isActive?: boolean;
  sortOrder?: number;
}

let cachedPaygProduct: Promise<BillingProduct | null> | null = null;
let cachedProducts: Promise<BillingProduct[]> | null = null;

type BillingMode = NonNullable<BillingProduct["billingMode"]>;
type CodingPlanFulfillmentMode = NonNullable<
  BillingProduct["codingPlanFulfillmentMode"] | BillingProduct["fulfillmentMode"]
>;

interface ResolveBillingProductOptions {
  productId?: string | null;
  productSlug?: string | null;
  billingModes?: BillingMode[];
  fulfillmentModes?: CodingPlanFulfillmentMode[];
  fallbackSlugs?: string[];
  allowSingleActiveFallback?: boolean;
}

function normalize(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function canonicalSlug(value: string | null | undefined): string {
  return normalize(value).replace(/[\s_-]+/g, "");
}

function findProductBySlug(products: BillingProduct[], slug: string | null | undefined): BillingProduct | null {
  const normalizedSlug = normalize(slug);
  if (!normalizedSlug) return null;

  const exact = products.find((product) => normalize(product.slug) === normalizedSlug);
  if (exact) return exact;

  const canonical = canonicalSlug(slug);
  if (!canonical) return null;

  const canonicalMatches = products.filter((product) => canonicalSlug(product.slug) === canonical);
  return canonicalMatches.length === 1 ? canonicalMatches[0] : null;
}

function productFulfillmentMode(product: BillingProduct): string | null {
  const value = product.codingPlanFulfillmentMode ?? product.fulfillmentMode ?? null;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function matchesFulfillmentMode(
  product: BillingProduct,
  fulfillmentModes?: CodingPlanFulfillmentMode[],
): boolean {
  if (!fulfillmentModes || fulfillmentModes.length === 0) return true;
  if (product.billingMode !== "CODING_PLAN") {
    return fulfillmentModes.includes("platform_model_package");
  }
  const mode = productFulfillmentMode(product);
  return Boolean(mode && fulfillmentModes.includes(mode));
}

async function listBillingProducts(): Promise<BillingProduct[]> {
  if (!cachedProducts) {
    cachedProducts = api
      .get<BillingProduct[]>("/billing/products", {
        skipAuthRedirect: true,
        skipTenantHeader: true,
      })
      .then((products) => products ?? [])
      .catch((err) => {
        cachedProducts = null;
        throw err;
      });
  }
  return cachedProducts;
}

function configuredProductId(): string | null {
  const envId =
    import.meta.env.VITE_PRODUCT_ID ||
    import.meta.env.VITE_PAYG_PRODUCT_ID ||
    "";
  return envId.trim() || null;
}

function configuredProductSlug(): string | null {
  const envSlug =
    import.meta.env.VITE_PRODUCT_SLUG ||
    import.meta.env.VITE_PAYG_PRODUCT_SLUG ||
    "";
  return envSlug.trim() || null;
}

function configuredTokenPlanProductId(): string | null {
  const envId =
    import.meta.env.VITE_TOKENPLAN_PRODUCT_ID ||
    import.meta.env.VITE_TOKEN_PLAN_PRODUCT_ID ||
    "";
  return envId.trim() || null;
}

function configuredTokenPlanProductSlug(): string {
  const envSlug =
    import.meta.env.VITE_TOKENPLAN_PRODUCT_SLUG ||
    import.meta.env.VITE_TOKEN_PLAN_PRODUCT_SLUG ||
    "Tokenplan";
  return envSlug.trim() || "Tokenplan";
}

function configuredTokenPlanResaleProductId(): string | null {
  const envId =
    import.meta.env.VITE_TOKENPLAN_RESALE_PRODUCT_ID ||
    import.meta.env.VITE_TOKEN_PLAN_RESALE_PRODUCT_ID ||
    "";
  return envId.trim() || null;
}

function configuredTokenPlanResaleProductSlug(): string {
  const envSlug =
    import.meta.env.VITE_TOKENPLAN_RESALE_PRODUCT_SLUG ||
    import.meta.env.VITE_TOKEN_PLAN_RESALE_PRODUCT_SLUG ||
    "TokenplanResale";
  return envSlug.trim() || "TokenplanResale";
}

function filterActiveProducts(
  products: BillingProduct[],
  billingModes?: BillingMode[],
  fulfillmentModes?: CodingPlanFulfillmentMode[],
): BillingProduct[] {
  return products.filter(
    (product) =>
      product.isActive !== false &&
      (!billingModes || billingModes.includes(product.billingMode ?? "")) &&
      matchesFulfillmentMode(product, fulfillmentModes),
  );
}

function chooseBillingProduct(
  products: BillingProduct[],
  options: ResolveBillingProductOptions,
): BillingProduct | null {
  const active = filterActiveProducts(products, options.billingModes, options.fulfillmentModes);
  if (active.length === 0) return null;

  const productId = options.productId?.trim();
  if (productId) {
    const matched = active.find((product) => product.id === productId);
    if (matched) return matched;
  }

  const matchedBySlug = findProductBySlug(active, options.productSlug);
  if (matchedBySlug) return matchedBySlug;

  for (const fallbackSlug of options.fallbackSlugs ?? []) {
    const matched = findProductBySlug(active, fallbackSlug);
    if (matched) return matched;
  }

  if (options.allowSingleActiveFallback !== false && active.length === 1) return active[0];
  return null;
}

function choosePaygProduct(products: BillingProduct[]): BillingProduct | null {
  const activePayg = filterActiveProducts(products, ["PAY_AS_YOU_GO"]);
  if (activePayg.length === 0) return null;

  const productId = configuredProductId();
  if (productId) {
    const matched = activePayg.find((product) => product.id === productId);
    if (matched) return matched;
  }

  const slug = configuredProductSlug();
  if (slug) {
    const matched = activePayg.find(
      (product) => product.slug.toLowerCase() === slug.toLowerCase(),
    );
    if (matched) return matched;
  }

  if (activePayg.length === 1) return activePayg[0];
  return null;
}

export async function resolveBillingProduct(
  options: ResolveBillingProductOptions,
): Promise<BillingProduct | null> {
  const products = await listBillingProducts();
  return chooseBillingProduct(products, options);
}

export async function resolveCurrentPaygProduct(): Promise<BillingProduct | null> {
  if (!cachedPaygProduct) {
    cachedPaygProduct = listBillingProducts()
      .then((products) => choosePaygProduct(products))
      .catch(() => {
        cachedPaygProduct = null;
        return null;
      });
  }
  return cachedPaygProduct;
}

export async function resolveCurrentTokenPlanProduct(): Promise<BillingProduct | null> {
  const configuredSlug = configuredTokenPlanProductSlug();
  return resolveBillingProduct({
    productId: configuredTokenPlanProductId(),
    productSlug: configuredSlug,
    billingModes: ["SUBSCRIPTION", "CODING_PLAN"],
    fulfillmentModes: ["platform_model_package"],
    fallbackSlugs: [configuredSlug, "Tokenplan", "Token Plan", "tokenplan", "token-plan", "token_plan"],
  });
}

export async function resolveCurrentTokenPlanResaleProduct(): Promise<BillingProduct | null> {
  const configuredSlug = configuredTokenPlanResaleProductSlug();
  return resolveBillingProduct({
    productId: configuredTokenPlanResaleProductId(),
    productSlug: configuredSlug,
    billingModes: ["CODING_PLAN"],
    fulfillmentModes: ["provider_resale"],
    fallbackSlugs: [
      configuredSlug,
      "TokenplanResale",
      "Tokenplan Resale",
      "tokenplan-resale",
      "tokenplan_resale",
      "Tokenplan_Resale",
      "CodingplanResale",
      "Codingplan Resale",
      "codingplan-resale",
      "coding-plan-resale",
      "codingplan_resale",
    ],
  });
}
