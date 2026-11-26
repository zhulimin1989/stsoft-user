import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, CheckCheck, Search } from "lucide-react";
import { toast } from "sonner";
import { ConsolePage } from "@/components/layout/page-shell";
import { useAnnouncements } from "../announcement-context";
import { announcementTypeKey } from "../labels";
import type { AnnouncementFilter } from "../types";

export default function AnnouncementsPage() {
  const { t, i18n } = useTranslation();
  const { items, unreadCount, openDetail, markAllRead } = useAnnouncements();
  const [filter, setFilter] = useState<AnnouncementFilter>("all");
  const [query, setQuery] = useState("");
  const lang = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en" : "zh";
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === "unread" && item.read) return false;
      if (filter === "important" && !item.isImportant) return false;
      if (!keyword) return true;
      return item.title.toLowerCase().includes(keyword) || item.content.toLowerCase().includes(keyword);
    });
  }, [filter, items, query]);

  return (
    <ConsolePage
      title={t("announcements.title")}
      description={t("announcements.description")}
      actions={
        <button type="button" className="ann-outline-button" disabled={!unreadCount} onClick={() => void markAllRead().then(() => toast.success(t("announcements.allRead")))}>
          <CheckCheck size={15} strokeWidth={1.8} /> {t("announcements.markAllRead")}
        </button>
      }
    >
      <div className="ann-page">
        <div className="ann-toolbar">
          <div className="ann-tabs" role="tablist" aria-label={t("announcements.filters")}>
            {([
              ["all", items.length],
              ["unread", unreadCount],
              ["important", items.filter((item) => item.isImportant).length],
            ] as const).map(([key, count]) => (
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={`ann-tab ${filter === key ? "is-active" : ""}`} onClick={() => setFilter(key)}>
                {t(`announcements.filter.${key}`)}
                <span className="ann-tab-count">{count}</span>
              </button>
            ))}
          </div>
          <label className="ann-search">
            <Search size={15} strokeWidth={1.8} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("announcements.search")} aria-label={t("announcements.search")} />
          </label>
        </div>
        {filtered.length === 0 ? (
          <div className="ann-empty">
            <h3>{query ? t("announcements.searchEmptyTitle") : t("announcements.emptyTitle")}</h3>
            <p>{query ? t("announcements.searchEmptyDescription") : t("announcements.emptyDescription")}</p>
          </div>
        ) : (
          <div className="ann-feed">
            {filtered.map((item) => (
              <button key={item.id} type="button" className={`ann-feed-row ${item.read ? "" : "is-unread"}`} onClick={() => void openDetail(item.id)}>
                <div className="ann-row-copy">
                  <div className="ann-row-meta">
                    <span>{t(announcementTypeKey(item.type))}</span>
                    {item.isImportant ? <span className="ann-tag">{t("announcements.important")}</span> : null}
                    <time dateTime={item.publishedAt}>
                      {new Date(item.publishedAt).toLocaleString(lang === "en" ? "en-US" : "zh-CN")}
                    </time>
                  </div>
                  <div className="ann-row-title">{item.title}</div>
                  <p className="ann-row-summary">{item.content}</p>
                </div>
                {item.read ? null : <span className="ann-unread-dot" aria-label={t("announcements.unread")} />}
                <ArrowRight size={15} strokeWidth={1.8} className="ann-row-arrow" />
              </button>
            ))}
          </div>
        )}
      </div>
    </ConsolePage>
  );
}
