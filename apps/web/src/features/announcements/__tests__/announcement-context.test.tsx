import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  AnnouncementProvider,
  useAnnouncements,
} from "../announcement-context";
import type { PortalAnnouncementList } from "../types";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  all: vi.fn(),
  open: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "account-1" } }),
}));
vi.mock("../api", () => ({
  listAnnouncements: mocks.list,
  markAnnouncementRead: mocks.read,
  markAllAnnouncementsRead: mocks.all,
  openAnnouncement: mocks.open,
}));
class Stream {
  static clients: Stream[] = [];
  onmessage?: () => void;
  close = vi.fn();
  constructor() {
    Stream.clients.push(this);
  }
}
const initial: PortalAnnouncementList = {
  items: [
    {
      id: "n1",
      revision: "v1",
      title: "公告",
      content: "正文",
      type: "important",
      isImportant: true,
      read: false,
      expired: false,
      withdrawn: false,
      publishedAt: "2026-10-22T01:00:00Z",
      updatedAt: "2026-10-22T01:00:00Z",
      targetAudience: "all",
    },
  ],
  unreadCount: 1,
  banner: null,
};
function Probe({ id }: { id: string }) {
  const c = useAnnouncements();
  return (
    <div>
      <span data-testid={id}>
        {c.unreadCount}:{c.active?.id ?? "closed"}
      </span>
      <button onClick={() => void c.dismissBanner("n1")}>关闭 {id}</button>
      <button onClick={() => void c.openDetail("n1")}>详情 {id}</button>
    </div>
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  Stream.clients = [];
  vi.stubGlobal("EventSource", Stream);
  mocks.list.mockResolvedValue(initial);
  mocks.read.mockResolvedValue({
    ...initial,
    unreadCount: 0,
    items: [{ ...initial.items[0], read: true }],
  });
  mocks.open.mockResolvedValue(initial);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("account-scoped announcement state", () => {
  it("receives persisted read invalidations in another online context, without localStorage dismissals", async () => {
    render(
      <>
        <AnnouncementProvider>
          <Probe id="one" />
        </AnnouncementProvider>
        <AnnouncementProvider>
          <Probe id="two" />
        </AnnouncementProvider>
      </>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("two").textContent).toBe("1:closed"),
    );
    fireEvent.click(screen.getByText("关闭 one"));
    await waitFor(() =>
      expect(screen.getByTestId("one").textContent).toBe("0:closed"),
    );
    expect(mocks.read).toHaveBeenCalledWith("n1", "v1");
    expect(mocks.open).not.toHaveBeenCalled();
    mocks.list.mockResolvedValue({
      ...initial,
      unreadCount: 0,
      items: [{ ...initial.items[0], read: true }],
    });
    act(() => Stream.clients[1].onmessage?.());
    await waitFor(() =>
      expect(screen.getByTestId("two").textContent).toBe("0:closed"),
    );
  });
  it("closes an open detail when a withdrawal arrives and does not fabricate read success on failure", async () => {
    mocks.open.mockRejectedValue(new Error("标记失败"));
    render(
      <AnnouncementProvider>
        <Probe id="one" />
      </AnnouncementProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("one").textContent).toBe("1:closed"),
    );
    fireEvent.click(screen.getByText("详情 one"));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith("n1", "v1"));
    expect(screen.getByTestId("one").textContent).toBe("1:n1");
    mocks.list.mockResolvedValue({
      items: [{ ...initial.items[0], withdrawn: true, read: true }],
      unreadCount: 1,
      banner: { ...initial.items[0], withdrawn: true },
    });
    act(() => Stream.clients[0].onmessage?.());
    await waitFor(() =>
      expect(screen.getByTestId("one").textContent).toBe("0:closed"),
    );
  });
});
