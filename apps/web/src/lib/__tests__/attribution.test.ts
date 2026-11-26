import { afterEach, describe, expect, it } from "vitest";
import {
  captureAttributionFromLocation,
  getStoredAttributionForRequest,
} from "../attribution";

describe("attribution capture", () => {
  afterEach(() => {
    window.localStorage.clear();
    window.history.pushState({}, "", "/");
    document.cookie = "raytone_consent=; Path=/; Max-Age=0";
    document.cookie = "_ga=; Path=/; Max-Age=0";
  });

  it("overwrites stored attribution when a new referral link is opened", () => {
    window.history.pushState({}, "", "/register?ref=OLD&utm_source=old");
    captureAttributionFromLocation();

    expect(getStoredAttributionForRequest()).toMatchObject({
      referralCode: "OLD",
      utmSource: "old",
    });

    window.history.pushState({}, "", "/register?ref=NEW&utm_source=new");
    captureAttributionFromLocation();

    expect(getStoredAttributionForRequest()).toMatchObject({
      referralCode: "NEW",
      utmSource: "new",
    });
  });

  it("keeps stored referral attribution when the next visit has only UTM parameters", () => {
    window.history.pushState({}, "", "/register?ref=CODE1234&utm_source=zai");
    captureAttributionFromLocation();

    window.history.pushState({}, "", "/register?utm_source=newsletter");
    captureAttributionFromLocation();

    expect(getStoredAttributionForRequest()).toMatchObject({
      referralCode: "CODE1234",
      utmSource: "zai",
    });
  });

  it("returns ordinary UTM attribution without requiring a referral code", () => {
    window.history.pushState(
      {},
      "",
      "/register?utm_source=engineering-blog&utm_medium=organic&utm_campaign=week-one&utm_term=agents",
    );
    captureAttributionFromLocation();

    expect(getStoredAttributionForRequest()).toMatchObject({
      utmSource: "engineering-blog",
      utmMedium: "organic",
      utmCampaign: "week-one",
      utmTerm: "agents",
      analyticsConsent: false,
    });
  });

  it("includes the GA client id only after shared analytics consent", () => {
    window.history.pushState({}, "", "/register?utm_source=raytone.ai");
    captureAttributionFromLocation();
    document.cookie = "raytone_consent=v2:1110:2026-07-22T00%3A00%3A00.000Z; Path=/";
    document.cookie = "_ga=GA1.1.123456789.987654321; Path=/";

    expect(getStoredAttributionForRequest()).toMatchObject({
      analyticsConsent: true,
      analyticsClientId: "123456789.987654321",
    });
  });
});
