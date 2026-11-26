import { Bell } from "lucide-react";
import { useAnnouncements } from "./announcement-context";

export function AnnouncementBell() {
  const { unreadCount, inboxOpen, openInbox } = useAnnouncements();
  return (
    <button
      type="button"
      className={`ann-bell ${inboxOpen ? "is-open" : ""}`}
      aria-label={`公告通知，${unreadCount} 条未读`}
      aria-haspopup="dialog"
      aria-expanded={inboxOpen}
      aria-controls={inboxOpen ? "announcement-dialog" : undefined}
      onClick={openInbox}
    >
      <Bell size={16} strokeWidth={1.8} />
      {unreadCount > 0 && (
        <span className="ann-bell-badge">
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      )}
    </button>
  );
}
