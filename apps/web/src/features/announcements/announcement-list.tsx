import type { RefObject } from "react";
import { ArrowRight, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { useAnnouncements } from "./announcement-context";

export function AnnouncementList({
  view,
  onViewChange,
  onSelect,
  scrollRef,
}: {
  view: "unread" | "all";
  onViewChange: (view: "unread" | "all") => void;
  onSelect: (id: string) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const { items, unreadCount, markAllRead, loading, error } =
    useAnnouncements();
  const visible =
    view === "all"
      ? items
      : items.filter((item) => !item.read && !item.expired && !item.withdrawn);
  return (
    <>
      <div className="ann-inbox-actions">
        <div className="ann-inbox-filters" role="group" aria-label="公告筛选">
          <button
            type="button"
            className="ann-tab"
            aria-pressed={view === "unread"}
            onClick={() => onViewChange("unread")}
          >
            未读<span className="ann-tab-count">{unreadCount}</span>
          </button>
          <button
            type="button"
            className="ann-tab"
            aria-pressed={view === "all"}
            onClick={() => onViewChange("all")}
          >
            全部<span className="ann-tab-count">{items.length}</span>
          </button>
        </div>
        <button
          type="button"
          className="ann-text-button"
          disabled={!unreadCount || loading}
          onClick={() => {
            void markAllRead()
              .then(() => toast.success("已全部标为已读"))
              .catch(() => toast.error("标记失败，请重试"));
          }}
        >
          <CheckCheck size={14} />
          全部标为已读
        </button>
      </div>
      <div className="ann-inbox-list" ref={scrollRef} aria-busy={loading}>
        {!visible.length && (
          <div className="ann-empty">
            <h3>
              {loading
                ? "正在加载…"
                : error
                  ? "暂时无法加载公告"
                  : view === "all"
                    ? "暂无公告"
                    : "暂无未读公告"}
            </h3>
            <p>
              {view === "unread"
                ? "已读和过期记录可在全部公告中查看"
                : "平台动态与服务通知会在这里展示"}
            </p>
          </div>
        )}
        {visible.map((item) => {
          const unread = !item.read && !item.expired && !item.withdrawn;
          return (
            <button
              key={item.id}
              data-announcement-id={item.id}
              type="button"
              className={`ann-row ${unread ? "is-unread" : ""}`}
              onClick={() => onSelect(item.id)}
            >
              <div className="ann-row-copy">
                <div className="ann-row-meta">
                  <span className={item.isImportant ? "ann-tag" : ""}>
                    {item.isImportant ? "重要通知" : "普通公告"}
                  </span>
                  {item.expired && (
                    <span className="ann-expired-tag">已过期</span>
                  )}
                  {item.withdrawn && (
                    <span className="ann-expired-tag">已撤回</span>
                  )}
                  <time dateTime={item.publishedAt}>
                    {new Date(item.publishedAt).toLocaleString("zh-CN", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
                <div className="ann-row-title">
                  {item.title || item.content}
                </div>
                {item.title && (
                  <p className="ann-row-summary">{item.content}</p>
                )}
              </div>
              {unread && <span className="ann-unread-dot" aria-label="未读" />}
              <ArrowRight
                size={16}
                className="ann-inbox-row-arrow"
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
      <div className="ann-inbox-foot">
        <span>打开详情后标记已读</span>
        <span>{visible.length} 条公告</span>
      </div>
    </>
  );
}
