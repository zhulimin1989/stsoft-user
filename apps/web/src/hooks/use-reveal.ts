import { useEffect, useRef } from "react";

/**
 * IntersectionObserver hook — 元素进入视口时添加 'visible' 类，
 * 配合 globals.css 中的 .reveal 实现滚动渐入动画。
 */
export function useReveal<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.15 },
    );

    // Observe the container and all children with .reveal
    const targets = el.querySelectorAll(".reveal");
    targets.forEach((t) => observer.observe(t));
    if (el.classList.contains("reveal")) observer.observe(el);

    return () => observer.disconnect();
  }, []);

  return ref;
}
