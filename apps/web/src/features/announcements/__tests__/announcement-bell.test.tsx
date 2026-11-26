import {
  act,
  fireEvent,
  render,
  screen,
  cleanup,
} from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { AnnouncementBell } from "../announcement-bell";
import { AnnouncementBanner } from "../announcement-banner";
import { AnnouncementDetailDialog } from "../announcement-detail-dialog";
import type { PortalAnnouncement } from "../types";

const state = vi.hoisted(() => ({
  items: [] as PortalAnnouncement[],
  unreadCount: 1,
  loading: false,
  error: null as string | null,
  active: null as PortalAnnouncement | null,
  inboxOpen: false,
  openInbox: vi.fn(),
  closeInbox: vi.fn(),
  openDetail: vi.fn(async () => undefined),
  markAllRead: vi.fn(async () => undefined),
  dismissBanner: vi.fn(async () => undefined),
  refresh: vi.fn(async () => undefined),
  closeDetail: vi.fn(),
}));
vi.mock("../announcement-context", () => ({ useAnnouncements: () => state }));
const notice = (
  changes: Partial<PortalAnnouncement> = {},
): PortalAnnouncement => ({
  id: "a1",
  revision: "r1",
  title: "维护通知",
  content: "今晚维护正文",
  type: "important",
  targetAudience: "all",
  isImportant: true,
  publishedAt: "2026-10-20T02:00:00Z",
  updatedAt: "2026-10-20T02:00:00Z",
  read: false,
  expired: false,
  withdrawn: false,
  ...changes,
});
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, {
    items: [notice()],
    unreadCount: 1,
    loading: false,
    error: null,
    active: null,
    inboxOpen: false,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("announcement inbox and banners", () => {
  it("opens the centered inbox without marking anything read or opening a detail", () => {
    render(<AnnouncementBell />);
    fireEvent.click(screen.getByRole("button", { name: /公告通知，1 条未读/ }));
    expect(state.openInbox).toHaveBeenCalledTimes(1);
    expect(state.openDetail).not.toHaveBeenCalled();
    expect(state.markAllRead).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("shows read/expired history only in all view, with a return action and no independent-page link", () => {
    state.items.push(
      notice({ id: "expired", title: "旧公告", expired: true }),
      notice({ id: "read", title: "已读正文", read: true }),
    );
    state.inboxOpen = true;
    render(<AnnouncementDetailDialog />);
    expect(screen.queryByText("旧公告")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^全部\s*\d/ }));
    expect(screen.getByText("旧公告")).toBeTruthy();
    expect(screen.getByText("已过期")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^未读/ }));
    expect(screen.queryByText("已读正文")).toBeNull();
  });
  it("falls back to content, caps unread count and does not disguise loading failures as an empty inbox", () => {
    Object.assign(state, {
      items: [notice({ title: "" })],
      unreadCount: 123,
      error: "网络异常",
    });
    state.inboxOpen = true;
    render(
      <>
        <AnnouncementBell />
        <AnnouncementDetailDialog />
      </>,
    );
    expect(screen.getByText("99+")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /公告通知/ }));
    expect(screen.getByText("今晚维护正文")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(state.refresh).toHaveBeenCalled();
  });
  it("rotates independent content banners, exposes manual navigation and closes via persisted read", async () => {
    vi.useFakeTimers();
    state.items.push(
      notice({ id: "a2", title: "第二条标题", content: "第二条正文" }),
    );
    render(<AnnouncementBanner />);
    expect(screen.queryByText("维护通知")).toBeNull();
    expect(screen.getByText("今晚维护正文")).toBeTruthy();
    act(() => vi.advanceTimersByTime(7000));
    expect(screen.getByText("第二条正文")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "上一条重要通知" }));
    fireEvent.click(
      screen.getByRole("button", { name: "关闭重要通知并标为已读" }),
    );
    expect(state.dismissBanner).toHaveBeenCalledWith("a1");
    await act(async () => {});
  });
  it("shows no banner for ordinary, read, expired or withdrawn messages", () => {
    state.items = [
      notice({ isImportant: false }),
      notice({ read: true }),
      notice({ expired: true }),
      notice({ withdrawn: true }),
    ];
    const { container } = render(<AnnouncementBanner />);
    expect(container.textContent).toBe("");
  });
  it("shows actual read status, audience and expiration, traps focus and closes on Escape", () => {
    state.active = notice({ title: "", expired: true, targetAudience: "plan" });
    state.inboxOpen = true;
    render(<AnnouncementDetailDialog />);
    expect(screen.getByRole("dialog", { name: "公告详情" })).toBeTruthy();
    expect(screen.getByText("套餐用户")).toBeTruthy();
    expect(screen.getByText("尚未标为已读")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement?.textContent).toContain("返回列表");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(state.closeInbox).toHaveBeenCalledTimes(1);
  });
});
