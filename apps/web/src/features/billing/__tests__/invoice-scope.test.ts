import { describe, expect, it } from "vitest";
import {
  API_INVOICE_DESCRIPTION,
  TOKEN_PLAN_INVOICE_DESCRIPTION,
  buildInvoiceApplicationMap,
  buildInvoicePurchaseMap,
  buildInvoiceScopedOrderRows,
  invoiceApplicationMatchesDescription,
} from "../invoice-scope";
import type { InvoiceApplication, InvoiceablePurchase } from "@ruidong/shared";

function application(
  id: string,
  status: InvoiceApplication["status"],
  items: Array<{
    orderId: string;
    description: "RAYTONE_API" | "TOKEN_PLAN";
    principalCents?: number;
  }>,
): InvoiceApplication {
  return {
    id,
    applicationNo: id,
    userId: "user-1",
    tenantId: "tenant-1",
    profileId: "profile-1",
    profileSnapshot: {},
    currency: "USD",
    subtotalCents: 1000,
    taxAmountCents: 0,
    totalCents: 1000,
    status,
    issuingEntity: null,
    invoiceNumber: null,
    issueDate: null,
    dueDate: null,
    issuedAt: null,
    pdfUrl: null,
    ofdUrl: null,
    rejectReason: null,
    voidReason: null,
    failedReason: null,
    reviewedBy: null,
    reviewedAt: null,
    idempotencyKey: null,
    createdAt: "2026-06-30T00:00:00.000Z",
    updatedAt: "2026-06-30T00:00:00.000Z",
    items: items.map((item, index) => ({
      id: `${id}-item-${index}`,
      applicationId: id,
      orderId: item.orderId,
      principalCents: item.principalCents ?? 1000,
      description: item.description,
      productName: "TokenPlan",
      serviceStart: null,
      serviceEnd: null,
      poNumber: null,
      createdAt: "2026-06-30T00:00:00.000Z",
    })),
  };
}

function purchase(orderId: string, description: "RAYTONE_API" | "TOKEN_PLAN"): InvoiceablePurchase {
  return {
    orderId,
    orderType: "SUBSCRIPTION",
    paidAt: "2026-06-30T00:00:00.000Z",
    paidAmountCents: 1000,
    bonusCents: 0,
    consumedPrincipalCents: 1000,
    occupiedInvoiceCents: 0,
    invoiceableCents: 1000,
    currency: "USD",
    productId: "product-1",
    productName: "TokenPlan",
    description,
    status: "invoiceable",
  };
}

describe("invoice scope helpers", () => {
  it("matches applications by invoice line description", () => {
    expect(
      invoiceApplicationMatchesDescription(
        application("app-token", "PENDING_REVIEW", [{ orderId: "order-1", description: "TOKEN_PLAN" }]),
        TOKEN_PLAN_INVOICE_DESCRIPTION,
      ),
    ).toBe(true);

    expect(
      invoiceApplicationMatchesDescription(
        application("app-api", "PENDING_REVIEW", [{ orderId: "order-1", description: "RAYTONE_API" }]),
        TOKEN_PLAN_INVOICE_DESCRIPTION,
      ),
    ).toBe(false);
  });

  it("builds scoped application maps and prefers issued applications", () => {
    const pending = application("app-pending", "PENDING_REVIEW", [
      { orderId: "order-1", description: "TOKEN_PLAN" },
    ]);
    const issued = application("app-issued", "ISSUED", [
      { orderId: "order-1", description: "TOKEN_PLAN" },
    ]);
    const cancelled = application("app-cancelled", "CANCELLED", [
      { orderId: "order-2", description: "TOKEN_PLAN" },
    ]);
    const failed = application("app-failed", "FAILED", [
      { orderId: "order-failed", description: "TOKEN_PLAN" },
    ]);
    const rejected = application("app-rejected", "REJECTED", [
      { orderId: "order-rejected", description: "TOKEN_PLAN" },
    ]);
    const api = application("app-api", "ISSUED", [
      { orderId: "order-3", description: "RAYTONE_API" },
    ]);

    const map = buildInvoiceApplicationMap(
      [pending, issued, cancelled, failed, rejected, api],
      TOKEN_PLAN_INVOICE_DESCRIPTION,
    );

    expect(map.get("order-1")?.id).toBe("app-issued");
    expect(map.has("order-2")).toBe(false);
    expect(map.get("order-failed")?.id).toBe("app-failed");
    expect(map.has("order-rejected")).toBe(false);
    expect(map.has("order-3")).toBe(false);
  });

  it("builds purchase maps only for the requested invoice scope", () => {
    const map = buildInvoicePurchaseMap(
      [purchase("order-token", "TOKEN_PLAN"), purchase("order-api", "RAYTONE_API")],
      API_INVOICE_DESCRIPTION,
    );

    expect(map.has("order-token")).toBe(false);
    expect(map.get("order-api")?.description).toBe(API_INVOICE_DESCRIPTION);
  });

  it("keeps applied orders visible when they no longer have invoiceable purchase rows", () => {
    const issued = application("app-issued", "ISSUED", [
      { orderId: "order-issued", description: "TOKEN_PLAN" },
    ]);

    const rows = buildInvoiceScopedOrderRows([], [issued], TOKEN_PLAN_INVOICE_DESCRIPTION);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orderId: "order-issued",
      amountCents: 1000,
      productName: "TokenPlan",
      purchase: null,
      application: issued,
    });
  });

  it("shows the applied invoice amount when an issued purchase has no remaining invoiceable cents", () => {
    const issued = application("app-issued", "ISSUED", [
      { orderId: "order-issued", description: "TOKEN_PLAN", principalCents: 12000 },
    ]);
    const fullyOccupiedPurchase = {
      ...purchase("order-issued", "TOKEN_PLAN"),
      occupiedInvoiceCents: 12000,
      invoiceableCents: 0,
    };

    const rows = buildInvoiceScopedOrderRows(
      [fullyOccupiedPurchase],
      [issued],
      TOKEN_PLAN_INVOICE_DESCRIPTION,
    );

    expect(rows[0]).toMatchObject({
      orderId: "order-issued",
      amountCents: 12000,
      purchase: fullyOccupiedPurchase,
      application: issued,
    });
  });

  it("keeps failed applications as current rows for operations handling", () => {
    const failed = application("app-failed", "FAILED", [
      { orderId: "order-failed", description: "TOKEN_PLAN" },
    ]);

    const rows = buildInvoiceScopedOrderRows([], [failed], TOKEN_PLAN_INVOICE_DESCRIPTION);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orderId: "order-failed",
      application: failed,
    });
  });

  it("does not keep voided or red-offset applications as current rows", () => {
    const voided = application("app-voided", "VOIDED", [
      { orderId: "order-voided", description: "TOKEN_PLAN" },
    ]);
    const redOffset = application("app-red-offset", "RED_OFFSET", [
      { orderId: "order-red-offset", description: "TOKEN_PLAN" },
    ]);

    const rows = buildInvoiceScopedOrderRows([], [voided, redOffset], TOKEN_PLAN_INVOICE_DESCRIPTION);

    expect(rows).toHaveLength(0);
  });
});
