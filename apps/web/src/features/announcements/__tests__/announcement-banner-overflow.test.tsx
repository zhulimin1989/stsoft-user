import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncementBanner } from "../announcement-banner";
import type { PortalAnnouncement } from "../types";

const state = vi.hoisted(() => ({
  items: [] as PortalAnnouncement[],
  openDetail: vi.fn(async () => undefined),
  dismissBanner: vi.fn(async () => undefined),
}));
vi.mock("../announcement-context", () => ({ useAnnouncements: () => state }));
const notice = (id = "a1", content = "公告正文"): PortalAnnouncement => ({
  id, revision: id, title: "", content, type: "important", isImportant: true,
  targetAudience: "all", read: false, expired: false, withdrawn: false,
  publishedAt: "2026-10-23T00:00:00Z", updatedAt: "2026-10-23T00:00:00Z",
});
let capacity: number;
let textWidth: number;
let gap: number;
class Observer {
  static instances: Observer[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(public measure: () => void) { Observer.instances.push(this); }
}
function resize() { act(() => Observer.instances[Observer.instances.length - 1]?.measure()); }
beforeEach(() => {
  capacity = 200;
  textWidth = 100;
  gap = 0;
  Observer.instances = [];
  state.items = [notice()];
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", Observer);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("ann-banner-copy")
      ? capacity - (this.parentElement?.querySelector(".ann-banner-action") ? 40 + gap : 0)
      : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.parentElement?.classList.contains("ann-banner-copy")
      ? Math.max(textWidth, this.parentElement.clientWidth) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("ann-banner-action") ? 40 : 0;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("announcement banner overflow action", () => {
  it("hides the action when all text fits, including an exact fit", () => {
    textWidth = capacity;
    render(<AnnouncementBanner />);
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
  });
  it("opens the current announcement only when content overflows", () => {
    textWidth = 300;
    render(<AnnouncementBanner />);
    fireEvent.click(screen.getByRole("button", { name: "查看全部" }));
    expect(state.openDetail).toHaveBeenCalledWith("a1");
    expect(state.dismissBanner).not.toHaveBeenCalled();
  });
  it("reclaims the action width and gap on expansion without sticking or oscillating", () => {
    textWidth = 210;
    render(<AnnouncementBanner />);
    expect(screen.getByRole("button", { name: "查看全部" })).toBeInTheDocument();
    gap = 10;
    screen.getByRole("region", { name: "重要通知" }).style.columnGap = "10px";
    capacity = 220;
    resize();
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
    resize();
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
    capacity = 100;
    resize();
    expect(screen.getByRole("button", { name: "查看全部" })).toBeInTheDocument();
  });
  it("remeasures changed content and carousel items instead of using a character limit", () => {
    textWidth = 300;
    state.items.push(notice("a2", "短正文"));
    const page = render(<AnnouncementBanner />);
    textWidth = 30;
    fireEvent.click(screen.getByRole("button", { name: "下一条重要通知" }));
    expect(screen.getByText("短正文")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
    state.items[1] = { ...state.items[1], content: "另一段正文" };
    textWidth = 400;
    page.rerender(<AnnouncementBanner />);
    expect(screen.getByRole("button", { name: "查看全部" })).toBeInTheDocument();
  });
  it("supports window resize without ResizeObserver and ignores zero-width hidden containers", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    capacity = 0;
    render(<AnnouncementBanner />);
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
    capacity = 50;
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("button", { name: "查看全部" })).toBeInTheDocument();
    capacity = 200;
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("button", { name: "查看全部" })).toBeNull();
  });
  it("disconnects observation when the banner disappears or unmounts", () => {
    const page = render(<AnnouncementBanner />);
    const observer = Observer.instances[0];
    expect(observer.observe).toHaveBeenCalledTimes(2);
    state.items = [];
    page.rerender(<AnnouncementBanner />);
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    page.unmount();
  });
});
