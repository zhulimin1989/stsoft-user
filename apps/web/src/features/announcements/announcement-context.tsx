import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@/hooks/use-auth";
import { resolveApiBase } from "@/lib/api-base";
import {
  listAnnouncements,
  markAllAnnouncementsRead,
  markAnnouncementRead,
  openAnnouncement,
} from "./api";
import type { PortalAnnouncement, PortalAnnouncementList } from "./types";

const EMPTY: PortalAnnouncementList = {
  items: [],
  unreadCount: 0,
  banner: null,
};
type ContextValue = {
  items: PortalAnnouncement[];
  unreadCount: number;
  banner: PortalAnnouncement | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  openDetail: (id: string) => Promise<void>;
  closeDetail: () => void;
  active: PortalAnnouncement | null;
  inboxOpen: boolean;
  openInbox: () => void;
  closeInbox: () => void;
  markAllRead: () => Promise<void>;
  dismissBanner: (id: string) => Promise<void>;
};
const AnnouncementContext = createContext<ContextValue | null>(null);

export function AnnouncementProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id;
  const identity = useRef(userId);
  identity.current = userId;
  const [data, setData] = useState(EMPTY);
  const [active, setActive] = useState<PortalAnnouncement | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const apply = useCallback((next: PortalAnnouncementList) => {
    const items = next.items.filter((item) => !item.withdrawn);
    setData({
      ...next,
      items,
      unreadCount: items.filter((item) => !item.read && !item.expired).length,
      banner: next.banner?.withdrawn ? null : next.banner,
    });
    setActive((current) =>
      current ? (items.find((r) => r.id === current.id) ?? null) : null,
    );
  }, []);
  // 串行应用快照，避免慢轮询覆盖刚完成的已读/编辑推送结果。
  const request = useCallback(
    (action: () => Promise<PortalAnnouncementList>) => {
      const task = queue.current
        .catch(() => undefined)
        .then(async () => {
          if (!userId || identity.current !== userId) return;
          setLoading(true);
          try {
            const next = await action();
            if (identity.current === userId) {
              apply(next);
              setError(null);
            }
          } catch (err) {
            if (identity.current === userId)
              setError(
                err instanceof Error ? err.message : "公告加载失败，请重试",
              );
            throw err;
          } finally {
            if (identity.current === userId) setLoading(false);
          }
        });
      queue.current = task;
      return task;
    },
    [apply, userId],
  );
  const refresh = useCallback(
    () => request(listAnnouncements).catch(() => undefined),
    [request],
  );
  useLayoutEffect(() => {
    setData(EMPTY);
    setActive(null);
    setInboxOpen(false);
    setError(null);
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!userId) return;
    const stream =
      typeof EventSource !== "undefined"
        ? new EventSource(`${resolveApiBase()}/announcements/events`, {
            withCredentials: true,
          })
        : null;
    let debounce: number | undefined;
    if (stream)
      stream.onmessage = () => {
        window.clearTimeout(debounce);
        debounce = window.setTimeout(() => {
          void refresh();
        }, 100);
      };
    const timer = window.setInterval(() => {
      void refresh();
    }, 60_000);
    const focus = () => {
      void refresh();
    };
    window.addEventListener("focus", focus);
    return () => {
      stream?.close();
      window.clearTimeout(debounce);
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [refresh, userId]);
  const openDetail = useCallback(
    async (id: string) => {
      const item = data.items.find((r) => r.id === id);
      if (!item) return;
      setActive(item);
      setInboxOpen(true);
      await request(() => openAnnouncement(id, item.revision)).catch(
        () => undefined,
      );
    },
    [data.items, request],
  );
  const dismissBanner = useCallback(
    async (id: string) => {
      const item = data.items.find((r) => r.id === id);
      if (item) await request(() => markAnnouncementRead(id, item.revision));
    },
    [data.items, request],
  );
  const markAllRead = useCallback(
    () =>
      request(() =>
        markAllAnnouncementsRead(
          data.items.filter((r) => !r.read && !r.expired && !r.withdrawn),
        ),
      ),
    [data.items, request],
  );
  const closeDetail = useCallback(() => setActive(null), []);
  const openInbox = useCallback(() => {
    setActive(null);
    setInboxOpen(true);
  }, []);
  const closeInbox = useCallback(() => {
    setActive(null);
    setInboxOpen(false);
  }, []);
  const value = useMemo(
    () => ({
      ...data,
      active,
      inboxOpen,
      openInbox,
      closeInbox,
      loading,
      error,
      refresh,
      openDetail,
      closeDetail,
      markAllRead,
      dismissBanner,
    }),
    [
      data,
      active,
      inboxOpen,
      openInbox,
      closeInbox,
      loading,
      error,
      refresh,
      openDetail,
      closeDetail,
      markAllRead,
      dismissBanner,
    ],
  );
  return (
    <AnnouncementContext.Provider value={value}>
      {children}
    </AnnouncementContext.Provider>
  );
}
export function useAnnouncements() {
  const context = useContext(AnnouncementContext);
  if (!context)
    throw new Error(
      "useAnnouncements must be used within AnnouncementProvider",
    );
  return context;
}
export function useOptionalAnnouncements() {
  return useContext(AnnouncementContext);
}
