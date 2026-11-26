import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect } from "vitest";
import { RechargePackCard } from "../recharge-pack-card";

describe("RechargePackCard", () => {
  const packs = [
    { amountCents: 1000 },
    { amountCents: 5000, recommended: true },
    { amountCents: 20000 },
  ];

  it("渲染 3 档套餐 + 自定义", () => {
    render(<MemoryRouter><RechargePackCard packs={packs} /></MemoryRouter>);
    expect(screen.getByText("$10.00")).toBeInTheDocument();
    expect(screen.getByText("$50.00")).toBeInTheDocument();
    expect(screen.getByText("$200.00")).toBeInTheDocument();
    expect(screen.getByText("自定义")).toBeInTheDocument();
  });

  it("推荐套餐显示标签", () => {
    render(<MemoryRouter><RechargePackCard packs={packs} /></MemoryRouter>);
    expect(screen.getByText("推荐")).toBeInTheDocument();
  });

  it("套餐链接指向 /credits?amount=N", () => {
    render(<MemoryRouter><RechargePackCard packs={packs} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /\$10/ })).toHaveAttribute("href", "/credits?amount=10");
    expect(screen.getByRole("link", { name: /\$50/ })).toHaveAttribute("href", "/credits?amount=50");
  });

  it("空 packs（后端未提供）→ 退化只显示自定义", () => {
    render(<MemoryRouter><RechargePackCard packs={[]} /></MemoryRouter>);
    expect(screen.getByText("自定义")).toBeInTheDocument();
    expect(screen.queryByText("$10.00")).not.toBeInTheDocument();
  });
});
