import { describe, expect, it } from "vitest";
import {
  DOC_CURRENCY_CODE_PLACEHOLDER,
  DOC_CURRENCY_SYMBOL_PLACEHOLDER,
  rewriteDocCurrencyPlaceholders,
} from "../docs-runtime";

describe("rewriteDocCurrencyPlaceholders", () => {
  it("renders guide currency placeholders from the deployment currency", () => {
    const source = `Cost (${DOC_CURRENCY_CODE_PLACEHOLDER}): ${DOC_CURRENCY_SYMBOL_PLACEHOLDER}5.00`;

    expect(rewriteDocCurrencyPlaceholders(source, "cny")).toBe("Cost (CNY): ¥5.00");
    expect(rewriteDocCurrencyPlaceholders(source, "usd")).toBe("Cost (USD): $5.00");
  });

  it("does not rewrite unrelated document content", () => {
    const legalText = "The governing currency in this signed agreement is US$5.";

    expect(rewriteDocCurrencyPlaceholders(legalText, "cny")).toBe(legalText);
  });
});
