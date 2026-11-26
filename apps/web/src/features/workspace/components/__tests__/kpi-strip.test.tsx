import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect } from "vitest";
import { KpiStrip } from "../kpi-strip";

const baseProps = {
  balance: { balanceCents: 23158, rechargedCents: 20000, giftedCents: 3158 },
  periodSpendCents: 1842,
  periodRequests: 12847,
  weekRequestsDeltaPct: 3.2,
  activeKeys: 3,
  totalKeys: 5,
};

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("KpiStrip", () => {
  it("额度卡显示双钱包说明", () => {
    wrap(<KpiStrip {...baseProps} />);
    expect(screen.getByText("$231.58")).toBeInTheDocument();
    expect(screen.getByText(/购买\s*\$200/)).toBeInTheDocument();
    expect(screen.getByText(/赠送\s*\$31\.58/)).toBeInTheDocument();
  });

  it("区间花费显示实时扣费说明", () => {
    wrap(<KpiStrip {...baseProps} />);
    const card = screen.getByText("区间花费").closest("div")!;
    expect(card.textContent).toContain("$18.42");
    expect(card.textContent).toContain("按 token 实时扣费");
  });

  it("活跃 Key 显示总数副文案", () => {
    wrap(<KpiStrip {...baseProps} />);
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("共 5 个")).toBeInTheDocument();
  });

  it("额度 < $10 → 额度卡 warning 描边", () => {
    wrap(<KpiStrip {...baseProps} balance={{ balanceCents: 500, rechargedCents: 500, giftedCents: 0 }} />);
    expect(screen.getByTestId("kpi-balance")).toHaveAttribute("data-state", "low");
  });

  it("额度 = 0 → empty 态", () => {
    wrap(<KpiStrip {...baseProps} balance={{ balanceCents: 0, rechargedCents: 0, giftedCents: 0 }} />);
    expect(screen.getByTestId("kpi-balance")).toHaveAttribute("data-state", "empty");
  });

  it("balance=null → 错误态显示重试", () => {
    const onRetry = () => {};
    wrap(<KpiStrip {...baseProps} balance={null} balanceError onRetry={onRetry} />);
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("周环比正数 → text-chart-3", () => {
    wrap(<KpiStrip {...baseProps} weekRequestsDeltaPct={5.4} />);
    const el = screen.getByText(/↑.*5\.4%/);
    expect(el.className).toContain("text-chart-3");
  });

  it("周环比负数 → text-destructive", () => {
    wrap(<KpiStrip {...baseProps} weekRequestsDeltaPct={-2.1} />);
    const el = screen.getByText(/↓.*2\.1%/);
    expect(el.className).toContain("text-destructive");
  });

  it("区间未消费 → 显示 0 花费", () => {
    wrap(<KpiStrip {...baseProps} periodSpendCents={0} />);
    const card = screen.getByText("区间花费").closest("div")!;
    expect(card.textContent).toContain("$0.00");
    expect(card.textContent).toContain("按 token 实时扣费");
  });

  it("statsError → 区间花费/请求数显示加载失败", () => {
    wrap(<KpiStrip {...baseProps} statsError />);
    const spendCard = screen.getByText("区间花费").closest("div")!;
    const reqCard = screen.getByText("请求数").closest("div")!;
    expect(spendCard.textContent).toContain("加载失败");
    expect(spendCard.textContent).not.toContain("$18.42");
    expect(reqCard.textContent).toContain("加载失败");
    expect(reqCard.textContent).not.toContain("12,847");
  });

  it("keysError → 活跃 Key 卡显加载失败", () => {
    wrap(<KpiStrip {...baseProps} keysError />);
    const card = screen.getByText("活跃 Key").closest("a")!;
    expect(card.textContent).toContain("加载失败");
    expect(card.textContent).not.toContain("共 5 个");
  });
});
