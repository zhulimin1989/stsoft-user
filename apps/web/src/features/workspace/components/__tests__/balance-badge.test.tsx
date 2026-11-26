import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { BalanceBadge } from "../balance-badge";

function renderWithRouter(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe("BalanceBadge", () => {
  it("正常余额 → 金色 pill 显示金额", () => {
    renderWithRouter(<BalanceBadge balanceCents={23158} />);
    expect(screen.getByText("$231.58")).toBeInTheDocument();
    expect(screen.getByTestId("balance-badge")).toHaveAttribute("data-state", "normal");
  });

  it("余额 < $10 → warning 态", () => {
    renderWithRouter(<BalanceBadge balanceCents={500} />);
    expect(screen.getByTestId("balance-badge")).toHaveAttribute("data-state", "low");
  });

  it("余额 = 0 → error 态", () => {
    renderWithRouter(<BalanceBadge balanceCents={0} />);
    expect(screen.getByTestId("balance-badge")).toHaveAttribute("data-state", "empty");
  });

  it("balanceCents=null → 渲染中性占位 ($--)，无 data-state", () => {
    renderWithRouter(<BalanceBadge balanceCents={null} />);
    expect(screen.getByText("$--")).toBeInTheDocument();
    expect(screen.getByTestId("balance-badge")).not.toHaveAttribute(
      "data-state",
    );
  });
});
