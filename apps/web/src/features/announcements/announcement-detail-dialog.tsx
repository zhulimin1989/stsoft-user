import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Bell, CheckCheck, X } from "lucide-react";
import { renderAnnouncementMarkdown } from "./markdown";
import { useAnnouncements } from "./announcement-context";
import { AnnouncementList } from "./announcement-list";

const AUDIENCES: Record<string, string> = {
  all: "所有用户",
  free: "免费用户",
  plan: "套餐用户",
  api: "API 用户",
};

export function AnnouncementDetailDialog() {
  const {
    inboxOpen,
    active,
    closeDetail,
    closeInbox,
    openDetail,
    error,
    refresh,
  } = useAnnouncements();
  const [view, setView] = useState<"unread" | "all">("unread");
  const dialog = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const scroll = useRef(0);
  const selected = useRef<string | null>(null);

  useEffect(() => {
    if (!inboxOpen) {
      setView("unread");
      scroll.current = 0;
      selected.current = null;
      return;
    }
    const previous = document.activeElement as HTMLElement | null;
    const bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeInbox();
        return;
      }
      if (e.key !== "Tab") return;
      const elements = Array.from(
        dialog.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], [tabindex="0"]',
        ) ?? [],
      ).filter((element) => !element.closest("[hidden]"));
      const first = elements[0],
        last = elements[elements.length - 1];
      if (
        e.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === dialog.current)
      ) {
        e.preventDefault();
        last?.focus();
      } else if (
        !e.shiftKey &&
        (document.activeElement === last ||
          document.activeElement === dialog.current)
      ) {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = bodyOverflow;
      document.removeEventListener("keydown", onKey);
      if (previous?.isConnected) previous.focus();
      else document.querySelector<HTMLButtonElement>(".ann-bell")?.focus();
    };
  }, [inboxOpen, closeInbox]);

  useLayoutEffect(() => {
    if (!inboxOpen) return;
    if (active) {
      back.current?.focus();
    } else {
      if (list.current) list.current.scrollTop = scroll.current;
      const row = Array.from(
        list.current?.querySelectorAll<HTMLButtonElement>(
          "[data-announcement-id]",
        ) ?? [],
      ).find((element) => element.dataset.announcementId === selected.current);
      (row ?? dialog.current)?.focus({ preventScroll: true });
    }
  }, [active?.id, inboxOpen]);

  if (!inboxOpen) return null;
  return (
    <div
      className="ann-dialog-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeInbox();
      }}
    >
      <section
        id="announcement-dialog"
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="announcement-dialog-title"
        className="ann-dialog ann-inbox"
      >
        <div
          className={`ann-dialog-toolbar ann-inbox-toolbar ${active ? "has-back" : ""}`}
        >
          {active && (
            <button
              ref={back}
              type="button"
              className="ann-text-button ann-inbox-back"
              onClick={closeDetail}
            >
              <ArrowLeft size={16} />
              返回列表
            </button>
          )}
          <h2 id="announcement-dialog-title">
            {!active && <Bell size={18} />}
            {active ? "公告详情" : "公告通知"}
          </h2>
          <button
            type="button"
            className="ann-icon-button ann-inbox-close"
            onClick={closeInbox}
            aria-label="关闭公告弹窗"
          >
            <X size={18} />
          </button>
        </div>
        {error && (
          <div role="alert" className="ann-feedback">
            {error}
            <button
              type="button"
              className="ann-text-button"
              onClick={() => void refresh()}
            >
              重试
            </button>
          </div>
        )}
        <div className="ann-inbox-list-view" hidden={!!active}>
          <AnnouncementList
            view={view}
            onViewChange={(next) => {
              setView(next);
              scroll.current = 0;
              if (list.current) list.current.scrollTop = 0;
            }}
            scrollRef={list}
            onSelect={(id) => {
              scroll.current = list.current?.scrollTop ?? 0;
              selected.current = id;
              void openDetail(id);
            }}
          />
        </div>
        {active && (
          <>
            <div className="ann-inbox-detail-body">
              <article className="ann-article">
                <div className="ann-kicker">
                  {active.isImportant ? "重要通知" : "普通公告"}
                  {active.expired
                    ? " · 已过期"
                    : active.withdrawn
                      ? " · 已撤回"
                      : ""}
                </div>
                {active.title && <h2>{active.title}</h2>}
                <div className="ann-article-meta">
                  <span>平台公告</span>
                  <time dateTime={active.publishedAt}>
                    {new Date(active.publishedAt).toLocaleString("zh-CN")}
                  </time>
                  <span>{AUDIENCES[active.targetAudience] ?? "定向通知"}</span>
                </div>
                <div
                  className="ann-article-body"
                  dangerouslySetInnerHTML={{
                    __html: renderAnnouncementMarkdown(active.content),
                  }}
                />
              </article>
            </div>
            <div className="ann-dialog-bottom">
              <span>
                {active.read ? (
                  <>
                    <CheckCheck size={14} />
                    已读
                  </>
                ) : (
                  "尚未标为已读"
                )}
              </span>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
