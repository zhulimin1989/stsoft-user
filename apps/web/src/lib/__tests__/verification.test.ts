import { describe, expect, it } from "vitest";
import {
  findVerifiedVerification,
  hasVerifiedVerification,
  shouldShowEnterpriseOnboardingStatus,
  verificationTypeForTenantType,
  type VerificationItem,
} from "@/lib/verification";

const personalVerified: VerificationItem = {
  type: "PERSONAL",
  status: "VERIFIED",
  verifiedAt: "2026-07-01T00:00:00.000Z",
  realNameMasked: "张*",
  idCardMasked: "110************1234",
};

const enterpriseVerified: VerificationItem = {
  type: "ENTERPRISE",
  status: "VERIFIED",
  verifiedAt: "2026-07-07T00:00:00.000Z",
  enterpriseName: "北京示例科技有限公司",
  uscc: "91110108MA00XXXXXX",
};

describe("verification subject selection", () => {
  it("maps tenant type to the matching verification type", () => {
    expect(verificationTypeForTenantType("enterprise")).toBe("ENTERPRISE");
    expect(verificationTypeForTenantType("personal")).toBe("PERSONAL");
    expect(verificationTypeForTenantType(undefined)).toBe("PERSONAL");
  });

  it("keeps personal verification selected for personal subjects even when enterprise is newer", () => {
    const items = [enterpriseVerified, personalVerified];

    expect(findVerifiedVerification(items, "PERSONAL")).toBe(personalVerified);
    expect(hasVerifiedVerification(items, "PERSONAL")).toBe(true);
  });

  it("selects enterprise verification only for enterprise subjects", () => {
    const items = [enterpriseVerified, personalVerified];

    expect(findVerifiedVerification(items, "ENTERPRISE")).toBe(enterpriseVerified);
    expect(hasVerifiedVerification([enterpriseVerified], "PERSONAL")).toBe(false);
  });

  it("keeps enterprise onboarding visible under personal subject until enterprise is fully active", () => {
    expect(
      shouldShowEnterpriseOnboardingStatus({
        currentVerificationType: "PERSONAL",
        enterpriseVerification: enterpriseVerified,
        enterpriseStatus: { verificationBadgeStatus: "VERIFYING" },
      }),
    ).toBe(true);

    expect(
      shouldShowEnterpriseOnboardingStatus({
        currentVerificationType: "PERSONAL",
        enterpriseVerification: enterpriseVerified,
        enterpriseStatus: { verificationBadgeStatus: "VERIFIED" },
      }),
    ).toBe(false);
  });

  it("shows enterprise onboarding for enterprise subjects even after activation", () => {
    expect(
      shouldShowEnterpriseOnboardingStatus({
        currentVerificationType: "ENTERPRISE",
        enterpriseVerification: enterpriseVerified,
        enterpriseStatus: { verificationBadgeStatus: "VERIFIED" },
      }),
    ).toBe(true);
  });
});
