import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncementProvider } from "../announcement-context";
import { AnnouncementBell } from "../announcement-bell";
import { AnnouncementDetailDialog } from "../announcement-detail-dialog";
import { AnnouncementBanner } from "../announcement-banner";
import type { PortalAnnouncementList } from "../types";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn(),
  all: vi.fn(),
  read: vi.fn(),
  userId: "user-a",
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: mocks.userId } }),
}));
vi.mock("../api", () => ({
  listAnnouncements: mocks.list,
  openAnnouncement: mocks.open,
  markAllAnnouncementsRead: mocks.all,
  markAnnouncementRead: mocks.read,
}));
const notice = {
  id: "a1",
  revision: "v1",
  title: "维护通知",
  content: "维护正文",
  type: "important",
  isImportant: true,
  publishedAt: "2026-10-22T01:00:00Z",
  updatedAt: "2026-10-22T01:00:00Z",
  targetAudience: "all",
  read: false,
  expired: false,
  withdrawn: false,
};
const initial: PortalAnnouncementList = {
  items: [
    notice,
    { ...notice, id: "a2", title: "活动通知", content: "活动正文", read: true },
  ],
  unreadCount: 1,
  banner: notice,
};
const read = {
  ...initial,
  unreadCount: 0,
  items: initial.items.map((item) => ({ ...item, read: true })),
};
function App() {
  return (
    <AnnouncementProvider>
      <AnnouncementBell />
      <AnnouncementBanner />
      <AnnouncementDetailDialog />
    </AnnouncementProvider>
  );
}
async function mount() {
  const result = render(<App />);
  await screen.findByRole("button", { name: "公告通知，1 条未读" });
  return result;
}
async function openInbox() {
  fireEvent.click(screen.getByRole("button", { name: "公告通知，1 条未读" }));
  return screen.findByRole("dialog", { name: "公告通知" });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.userId = "user-a";
  mocks.list.mockResolvedValue(initial);
  mocks.open.mockResolvedValue(read);
  mocks.all.mockResolvedValue(read);
});

afterEach(() => vi.restoreAllMocks());

describe("centered announcement list/detail navigation", () => {
  it("opens a modal list without reading, then navigates to detail in the same dialog", async () => {
    await mount();
    const dialog = await openInbox();
    expect(dialog).toHaveClass("ann-inbox");
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.all).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText("维护通知"));
    await screen.findByRole("dialog", { name: "公告详情" });
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(mocks.open).toHaveBeenCalledWith("a1", "v1");
    expect(screen.getByRole("button", { name: "返回列表" })).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "关闭公告弹窗" }),
    ).toBeInTheDocument();
    await screen.findByText("已读");
  });

  it("restores the list filter, scroll and row focus without another detail-open request", async () => {
    await mount();
    const dialog = await openInbox();
    fireEvent.click(within(dialog).getByRole("button", { name: /^全部\s*\d/ }));
    const list = dialog.querySelector<HTMLDivElement>(".ann-inbox-list")!;
    list.scrollTop = 180;
    fireEvent.click(within(dialog).getByText("活动通知"));
    await screen.findByRole("dialog", { name: "公告详情" });
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(screen.getByRole("dialog", { name: "公告通知" })).toBe(dialog);
    expect(
      within(dialog).getByRole("button", { name: /^全部\s*\d/ }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(list.scrollTop).toBe(180);
    expect(
      within(dialog).getByRole("button", { name: /活动通知/ }),
    ).toHaveFocus();
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it("closes the entire dialog from detail and reopens the unread list rather than old detail", async () => {
    await mount();
    const dialog = await openInbox();
    fireEvent.click(within(dialog).getByText("维护通知"));
    await screen.findByText("已读");
    fireEvent.click(screen.getByRole("button", { name: "关闭公告弹窗" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "公告通知，0 条未读" }),
    ).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "公告通知，0 条未读" }));
    await screen.findByRole("dialog", { name: "公告通知" });
    expect(screen.getByText("暂无未读公告")).toBeInTheDocument();
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it("closes with Escape or backdrop without marking a list entry read and restores body scroll", async () => {
    document.body.style.overflow = "auto";
    await mount();
    const dialog = await openInbox();
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("auto");
    const reopened = await openInbox();
    fireEvent.click(reopened.parentElement!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(dialog.isConnected).toBe(false);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.all).not.toHaveBeenCalled();
    document.body.style.overflow = "";
  });

  it("traps focus in detail without reaching the hidden list controls", async () => {
    await mount();
    const dialog = await openInbox();
    fireEvent.click(within(dialog).getByText("维护通知"));
    await screen.findByRole("dialog", { name: "公告详情" });
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "关闭公告弹窗" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getByRole("button", { name: "返回列表" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not reopen when a pending read request completes after closing", async () => {
    let resolve!: (data: PortalAnnouncementList) => void;
    mocks.open.mockReturnValue(
      new Promise<PortalAnnouncementList>((done) => {
        resolve = done;
      }),
    );
    await mount();
    const dialog = await openInbox();
    fireEvent.click(within(dialog).getByText("维护通知"));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "关闭公告弹窗" }));
    await act(async () => {
      resolve(read);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "公告通知，0 条未读" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("allows a truncated banner detail to return to the list in the same modal", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(400);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "查看全部" }));
    const dialog = await screen.findByRole("dialog", { name: "公告详情" });
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(screen.getByRole("dialog", { name: "公告通知" })).toBe(dialog);
    expect(document.activeElement).toBe(dialog);
    width.mockRestore();
    scroll.mockRestore();
  });

  it("closes the inbox when the signed-in account changes", async () => {
    const result = await mount();
    await openInbox();
    mocks.userId = "user-b";
    mocks.list.mockResolvedValue({ items: [], unreadCount: 0, banner: null });
    result.rerender(<App />);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("维护通知")).not.toBeInTheDocument();
  });
});
