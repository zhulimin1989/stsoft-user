import type { InvoiceApplication } from "@ruidong/shared";

export function isInvoicePdfDownloadable(
  application: Pick<InvoiceApplication, "pdfUrl" | "items"> | Pick<InvoiceApplication, "pdfUrl">,
) {
  const files = [
    application.pdfUrl,
    ...(("items" in application ? application.items : []) ?? []).map((item) => item.pdfUrl),
  ].filter((url): url is string => Boolean(url));
  return files.some((url) => !url.startsWith("/storage/invoices/"));
}
