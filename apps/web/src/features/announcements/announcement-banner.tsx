import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Megaphone, X } from "lucide-react";
import { toast } from "sonner";
import { useAnnouncements } from "./announcement-context";

export function AnnouncementBanner() {
  const { items, openDetail, dismissBanner } = useAnnouncements();
  const banners = items.filter(
    (r) => r.isImportant && !r.read && !r.expired && !r.withdrawn,
  );
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const copyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const current = banners[index % Math.max(banners.length, 1)];
  const signature = banners.map((r) => `${r.id}:${r.revision}`).join(",");
  useEffect(() => {
    setIndex(0);
  }, [signature]);
  useLayoutEffect(() => {
    const copy = copyRef.current;
    const content = contentRef.current;
    if (!copy || !content) {
      setOverflowing(false);
      return;
    }
    const measure = () => {
      const action = actionRef.current;
      const gap = action && copy.parentElement
        ? Number.parseFloat(getComputedStyle(copy.parentElement).columnGap) || 0
        : 0;
      // Judge the space without the action, so its own width cannot keep it visible.
      const available = copy.clientWidth + (action?.offsetWidth ?? 0) + gap;
      setOverflowing(copy.clientWidth > 0 && content.scrollWidth > available);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(measure);
    observer?.observe(copy);
    observer?.observe(content);
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [current?.id, current?.revision, current?.content, banners.length]);
  useEffect(() => {
    if (banners.length < 2 || paused || busy) return;
    const timer = window.setInterval(
      () => setIndex((n) => (n + 1) % banners.length),
      7000,
    );
    return () => window.clearInterval(timer);
  }, [banners.length, paused, busy]);
  if (!current) return null;
  return (
    <section
      className="ann-banner ann-banner-prominent"
      aria-label="重要通知"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPaused(false);
      }}
    >
      <Megaphone size={17} />
      <span className="ann-banner-tag">重要通知</span>
      <div className="ann-banner-copy" ref={copyRef}>
        <span ref={contentRef}>{current.content.replace(/\s+/g, " ")}</span>
      </div>
      {overflowing && (
        <button
          ref={actionRef}
          className="ann-banner-action"
          type="button"
          onClick={() => void openDetail(current.id)}
        >
          查看全部
        </button>
      )}
      {banners.length > 1 && (
        <div className="ann-banner-controls">
          <button
            type="button"
            className="ann-icon-button"
            aria-label="上一条重要通知"
            onClick={() =>
              setIndex((n) => (n + banners.length - 1) % banners.length)
            }
          >
            <ChevronLeft size={14} />
          </button>
          <span aria-live="polite">
            {(index % banners.length) + 1}/{banners.length}
          </span>
          <button
            type="button"
            className="ann-icon-button"
            aria-label="下一条重要通知"
            onClick={() => setIndex((n) => (n + 1) % banners.length)}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
      <button
        className="ann-icon-button"
        type="button"
        disabled={busy}
        aria-label="关闭重要通知并标为已读"
        onClick={() => {
          setBusy(true);
          void dismissBanner(current.id)
            .catch(() => toast.error("标记已读失败，请重试"))
            .finally(() => setBusy(false));
        }}
      >
        <X size={15} />
      </button>
    </section>
  );
}
