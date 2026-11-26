import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RealnameBanner } from "@/components/layout/realname-banner";
import { RealnameGate } from "../realname-gate";

const statusMock = vi.hoisted(() => ({
  value: {
    loading: false,
    verified: true,
    inheritedFromEnterprise: true,
    managedByEnterpriseOwner: true,
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../use-realname-status", () => ({
  useRealnameStatus: () => statusMock.value,
}));

describe("enterprise member verification surfaces", () => {
  beforeEach(() => {
    statusMock.value = {
      loading: false,
      verified: true,
      inheritedFromEnterprise: true,
      managedByEnterpriseOwner: true,
    };
  });

  it("hides the banner and opens the gated feature after ACTIVE enterprise verification", () => {
    render(
      <MemoryRouter initialEntries={["/api-keys"]}>
        <RealnameBanner />
        <RealnameGate>
          <div>api-key-content</div>
        </RealnameGate>
      </MemoryRouter>,
    );

    expect(screen.getByText("api-key-content")).toBeInTheDocument();
    expect(screen.queryByText("verification.bannerHint")).not.toBeInTheDocument();
  });

  it("blocks pending enterprise members without directing them to repeat verification", () => {
    statusMock.value = {
      loading: false,
      verified: false,
      inheritedFromEnterprise: false,
      managedByEnterpriseOwner: true,
    };

    render(
      <MemoryRouter initialEntries={["/api-keys"]}>
        <RealnameBanner />
        <RealnameGate>
          <div>api-key-content</div>
        </RealnameGate>
      </MemoryRouter>,
    );

    expect(screen.getByText("verification.enterpriseManagedBanner")).toBeInTheDocument();
    expect(screen.getByText("verification.enterpriseManagedGateTitle")).toBeInTheDocument();
    expect(screen.queryByText("api-key-content")).not.toBeInTheDocument();
    expect(screen.queryByText("verification.bannerAction")).not.toBeInTheDocument();
    expect(screen.queryByText("verification.gateAction")).not.toBeInTheDocument();
  });
});
