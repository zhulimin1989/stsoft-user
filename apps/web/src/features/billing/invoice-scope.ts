import type {
  InvoiceApplication,
  InvoiceApplicationItem,
  InvoiceLineDescription,
  InvoiceApplicationStatus,
  InvoiceablePurchase,
} from "@ruidong/shared";

export const API_INVOICE_DESCRIPTION: InvoiceLineDescription = "RAYTONE_API";
export const TOKEN_PLAN_INVOICE_DESCRIPTION: InvoiceLineDescription = "TOKEN_PLAN";

export function invoiceApplicationMatchesDescription(
  application: InvoiceApplication,
  description: InvoiceLineDescription,
) {
  return application.items.some((item) => item.description === description);
}

export function invoicePurchaseMatchesDescription(
  purchase: InvoiceablePurchase,
  description: InvoiceLineDescription,
) {
  return purchase.description === description;
}

export function buildInvoiceApplicationMap(
  applications: InvoiceApplication[],
  description: InvoiceLineDescription,
) {
  const map = new Map<string, InvoiceApplication>();
  applications.forEach((application) => {
    if (!isActiveInvoiceApplicationStatus(application.status)) return;
    application.items.forEach((item) => {
      if (item.description !== description) return;
      const existing = map.get(item.orderId);
      if (!existing || (existing.status !== "ISSUED" && application.status === "ISSUED")) {
        map.set(item.orderId, application);
      }
    });
  });
  return map;
}

export function buildInvoicePurchaseMap(
  purchases: InvoiceablePurchase[],
  description: InvoiceLineDescription,
) {
  const map = new Map<string, InvoiceablePurchase>();
  purchases.forEach((purchase) => {
    if (invoicePurchaseMatchesDescription(purchase, description)) {
      map.set(purchase.orderId, purchase);
    }
  });
  return map;
}

export interface InvoiceScopedOrderRow {
  orderId: string;
  paidAt: string | null;
  productName: string | null;
  amountCents: number;
  currency: string | null;
  purchase: InvoiceablePurchase | null;
  application: InvoiceApplication | null;
}

function firstApplicationItemForDescription(
  application: InvoiceApplication,
  description: InvoiceLineDescription,
): InvoiceApplicationItem | null {
  return application.items.find((item) => item.description === description) ?? null;
}

export function buildInvoiceScopedOrderRows(
  purchases: InvoiceablePurchase[],
  applications: InvoiceApplication[],
  description: InvoiceLineDescription,
): InvoiceScopedOrderRow[] {
  const rows = new Map<string, InvoiceScopedOrderRow>();
  const applicationsByOrderId = buildInvoiceApplicationMap(applications, description);

  purchases
    .filter((purchase) => invoicePurchaseMatchesDescription(purchase, description))
    .forEach((purchase) => {
      rows.set(purchase.orderId, {
        orderId: purchase.orderId,
        paidAt: purchase.paidAt,
        productName: purchase.productName,
        amountCents: purchase.invoiceableCents,
        currency: purchase.currency,
        purchase,
        application: applicationsByOrderId.get(purchase.orderId) ?? null,
      });
    });

  applications.forEach((application) => {
    if (!isActiveInvoiceApplicationStatus(application.status)) return;
    const item = firstApplicationItemForDescription(application, description);
    if (!item) return;
    const existing = rows.get(item.orderId);
    const selectedApplication = applicationsByOrderId.get(item.orderId) ?? application;
    const selectedItem = firstApplicationItemForDescription(selectedApplication, description) ?? item;
    if (existing) {
      rows.set(item.orderId, {
        ...existing,
        amountCents: selectedItem.principalCents,
        application: selectedApplication,
      });
      return;
    }
    rows.set(item.orderId, {
      orderId: item.orderId,
      paidAt: application.createdAt,
      productName: item.productName,
      amountCents: selectedItem.principalCents,
      currency: application.currency,
      purchase: null,
      application: selectedApplication,
    });
  });

  return Array.from(rows.values()).sort(
    (a, b) => new Date(b.paidAt ?? 0).getTime() - new Date(a.paidAt ?? 0).getTime(),
  );
}

function isActiveInvoiceApplicationStatus(status: InvoiceApplicationStatus) {
  return status === "PENDING_REVIEW" || status === "APPROVED_ISSUING" || status === "ISSUED" || status === "FAILED";
}
