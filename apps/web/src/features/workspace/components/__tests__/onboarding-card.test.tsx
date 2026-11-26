import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, beforeEach } from "vitest";
import { OnboardingCard } from "../onboarding-card";

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("OnboardingCard", () => {
  beforeEach(() => localStorage.clear());

  it("初始 → 3 步全部 pending，第 1 步 active", () => {
    wrap(<OnboardingCard hasKey={false} balanceCents={0} />);
    expect(screen.getByText("创建 API Key")).toBeInTheDocument();
    expect(screen.getByText("购买 $10.00 额度试用")).toBeInTheDocument();
    expect(screen.getByText("复制示例代码调用")).toBeInTheDocument();
    expect(screen.getByTestId("step-1")).toHaveAttribute("data-state", "active");
    expect(screen.getByTestId("step-2")).toHaveAttribute("data-state", "pending");
  });

  it("hasKey=true → 步骤 1 完成、步骤 2 active", () => {
    wrap(<OnboardingCard hasKey={true} balanceCents={0} />);
    expect(screen.getByTestId("step-1")).toHaveAttribute("data-state", "done");
    expect(screen.getByTestId("step-2")).toHaveAttribute("data-state", "active");
  });

  it("hasKey + balance>0 → 步骤 1+2 完成、步骤 3 active", () => {
    wrap(<OnboardingCard hasKey={true} balanceCents={1000} />);
    expect(screen.getByTestId("step-3")).toHaveAttribute("data-state", "active");
  });

  it("点击 Tab 切换代码示例", () => {
    wrap(<OnboardingCard hasKey={true} balanceCents={1000} />);
    fireEvent.click(screen.getByRole("tab", { name: "Python" }));
    expect(screen.getByText(/from openai import OpenAI/i)).toBeInTheDocument();
  });

  it("点击复制后步骤 3 标记 done（写 localStorage）", () => {
    // jsdom 没有 navigator.clipboard，stub 一下
    Object.assign(navigator, { clipboard: { writeText: () => Promise.resolve() } });
    wrap(<OnboardingCard hasKey={true} balanceCents={1000} />);
    fireEvent.click(screen.getByRole("button", { name: /复制/ }));
    expect(localStorage.getItem("workspace:onboarding:copied")).toBe("true");
  });
});
