import { describe, expect, it } from "vitest";
import {
  formatCurrencyBalance,
  formatCurrencyDetail,
  formatCurrencyFixedDecimal,
  formatCurrencyUsageCost,
  formatExactDecimal,
  sumExactDecimals,
} from "../format";

describe("formatExactDecimal", () => {
  it("removes floating point tails from numeric values", () => {
    expect(formatExactDecimal(0.1315650000000310002)).toBe("0.131565");
    expect(formatExactDecimal(0.0008600000000000001)).toBe("0.00086");
  });

  it("limits decimal strings to the supported money precision", () => {
    expect(formatExactDecimal("0.1315650000000310002")).toBe("0.131565");
    expect(formatCurrencyDetail(0.1315650000000310002, "cny")).toBe("¥0.131565");
  });
});

describe("formatCurrencyBalance", () => {
  it("formats display amounts with two decimals", () => {
    expect(formatCurrencyBalance(0.9283545231, "cny")).toBe("¥0.93");
  });
});

describe("formatCurrencyUsageCost", () => {
  it("formats usage cost amounts with five decimals", () => {
    expect(formatCurrencyUsageCost(0.1015935266, "cny")).toBe("¥0.10159");
  });
});

describe("formatCurrencyFixedDecimal", () => {
  it("formats monetary amounts with five decimals", () => {
    expect(formatCurrencyFixedDecimal("16.7992027", "cny")).toBe("¥16.79920");
    expect(formatCurrencyFixedDecimal("2.2007973", "cny")).toBe("¥2.20080");
  });
});

describe("sumExactDecimals", () => {
  it("keeps decimal sums stable after normalization", () => {
    expect(sumExactDecimals(["0.0008600000000000001", "0.00021300000000000003"])).toBe(
      "0.001073",
    );
  });
});
