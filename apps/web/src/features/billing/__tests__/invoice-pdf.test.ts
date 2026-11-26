import { describe, expect, it } from "vitest";
import { isInvoicePdfDownloadable } from "../invoice-pdf";

describe("invoice pdf state", () => {
  it("treats object storage urls as downloadable", () => {
    expect(
      isInvoicePdfDownloadable({
        pdfUrl: "https://bucket.s3.amazonaws.com/invoices/inv-1.pdf",
      }),
    ).toBe(true);
  });

  it("treats legacy local storage urls as non-downloadable", () => {
    expect(
      isInvoicePdfDownloadable({
        pdfUrl: "/storage/invoices/inv-1.pdf",
      }),
    ).toBe(false);
  });
});
