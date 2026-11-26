import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { isDomesticDeployment } from "@/features/auth/auth-config";

// Bump the version suffix to re-show the promo after a campaign change.
// (v2 re-shows the redesigned card to users who already dismissed v1.)
const SEEN_KEY = "tokenplan:promo:seen:v2";

// Background artwork lives in public/ and is referenced by root-absolute path,
// matching the /provider-logos + /fonts convention in this app.
const IMAGE_URL = "/assets/tokenplan-launch.jpg";

const SPARKS = [
  { top: "18%", left: "58%", s: "18px", dur: "3.6s", delay: "0s" },
  { top: "44%", left: "52%", s: "11px", dur: "3.2s", delay: "0.9s" },
  { top: "30%", left: "86%", s: "15px", dur: "4.1s", delay: "1.6s" },
  { top: "66%", left: "74%", s: "10px", dur: "3.4s", delay: "2.3s" },
  { top: "12%", left: "73%", s: "9px", dur: "3.9s", delay: "1.2s" },
  { top: "52%", left: "93%", s: "13px", dur: "4.4s", delay: "0.4s" },
];

/**
 * Auto-shown promo introducing TokenPlan vendor plans on the /activity page.
 * Image-based launch card with a dark backdrop. Shows on every visit UNTIL the
 * user clicks GO or closes it (Esc / overlay / × button) — only those actions
 * persist the dismissal. Overseas-only (hidden on domestic deployments, which
 * don't use the vendor plan market). Zero runtime deps; icons are inline SVG
 * and every rule is `tp-`-prefixed / scoped under `.tp-modal`.
 */
export function TokenPlanPromoModal() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const eligible = !isDomesticDeployment();
  const [open, setOpen] = useState(
    () => eligible && localStorage.getItem(SEEN_KEY) !== "true",
  );

  function dismiss() {
    localStorage.setItem(SEEN_KEY, "true");
    setOpen(false);
  }

  function handleGo() {
    dismiss();
    navigate("/subscription/vendor/market");
  }

  // Lock background scroll while open and close on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!eligible || !open) return null;

  return (
    <div
      className="tp-modal"
      role="dialog"
      aria-modal="true"
      aria-label={t("tokenPlanPromo.title")}
      onClick={dismiss}
    >
      <style>{styles}</style>
      <div
        className="tp-card"
        role="img"
        aria-label={`${t("tokenPlanPromo.title")} — ${t("tokenPlanPromo.description")}`}
        style={{ backgroundImage: `url('${IMAGE_URL}')` }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="tp-close"
          type="button"
          aria-label={t("tokenPlanPromo.dismiss")}
          onClick={dismiss}
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>

        <div className="tp-sparkles" aria-hidden>
          {SPARKS.map((sp, i) => (
            <span
              key={i}
              className="tp-spark"
              style={{
                top: sp.top,
                left: sp.left,
                ["--s" as string]: sp.s,
                ["--dur" as string]: sp.dur,
                ["--delay" as string]: sp.delay,
              }}
            />
          ))}
        </div>

        <div className="tp-actions">
          <button className="tp-btn-go" type="button" onClick={handleGo}>
            <span>
              {t("tokenPlanPromo.go")}
              <svg
                className="tp-arrow"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

const styles = `
.tp-modal {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(9, 12, 22, 0.64);
  -webkit-backdrop-filter: blur(7px) saturate(115%);
  backdrop-filter: blur(7px) saturate(115%);
  animation: tp-backdrop 0.45s ease both;
}
.tp-modal * { box-sizing: border-box; }

@keyframes tp-backdrop { from { opacity: 0; } to { opacity: 1; } }

.tp-card {
  position: relative;
  width: 720px;
  max-width: 100%;
  aspect-ratio: 864 / 320;
  border-radius: 24px;
  overflow: hidden;
  background-color: #0B0B0D;
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  border: 1px solid rgba(232, 180, 100, 0.22);
  box-shadow:
    0 24px 52px -22px rgba(0, 0, 0, 0.5),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
  transform-origin: center;
  animation: tp-entry 0.62s cubic-bezier(0.34, 1.32, 0.5, 1) 0.06s backwards;
  transition:
    box-shadow 0.4s cubic-bezier(0.2, 0.8, 0.2, 1),
    transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.tp-card:hover {
  transform: translateY(-2px);
  box-shadow:
    0 30px 64px -24px rgba(0, 0, 0, 0.55),
    0 0 0 1px rgba(232, 180, 100, 0.35),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

@keyframes tp-entry {
  0%   { opacity: 0; transform: translateY(10px) scale(0.9); }
  55%  { opacity: 1; }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}

.tp-card::after {
  content: '';
  position: absolute;
  top: -20%;
  left: -60%;
  width: 40%;
  height: 140%;
  background: linear-gradient(105deg,
    transparent 0%,
    rgba(255, 252, 244, 0.05) 40%,
    rgba(255, 253, 248, 0.16) 50%,
    rgba(255, 252, 244, 0.05) 60%,
    transparent 100%);
  transform: skewX(-16deg);
  z-index: 1;
  pointer-events: none;
  animation: tp-glare 9s ease-in-out 1.2s infinite;
}

@keyframes tp-glare {
  0%        { left: -60%; }
  55%, 100% { left: 130%; }
}

.tp-sparkles { position: absolute; inset: 0; z-index: 1; pointer-events: none; }

.tp-spark {
  position: absolute;
  width: var(--s, 14px);
  height: var(--s, 14px);
  opacity: 0;
  transform: scale(0.4) rotate(0deg);
  animation: tp-twinkle var(--dur, 3.4s) ease-in-out var(--delay, 0s) infinite;
}
.tp-spark::before,
.tp-spark::after {
  content: '';
  position: absolute;
  inset: 0;
  background: radial-gradient(closest-side, rgba(255, 253, 248, 0.6), rgba(255, 248, 232, 0.22) 42%, transparent 72%);
}
.tp-spark::before {
  clip-path: polygon(50% 0, 58% 42%, 100% 50%, 58% 58%, 50% 100%, 42% 58%, 0 50%, 42% 42%);
}
.tp-spark::after {
  transform: scale(0.55);
  background: radial-gradient(closest-side, rgba(255, 254, 250, 0.75), rgba(255, 250, 238, 0.3) 46%, transparent 74%);
  border-radius: 50%;
}

@keyframes tp-twinkle {
  0%, 100% { opacity: 0; transform: scale(0.35) rotate(0deg); }
  45%      { opacity: 0.55; transform: scale(0.92) rotate(35deg); }
  60%      { opacity: 0.38; transform: scale(0.82) rotate(45deg); }
}

.tp-close {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 3;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: rgba(255, 255, 255, 0.82);
  background: rgba(10, 12, 20, 0.4);
  border: 1px solid rgba(255, 255, 255, 0.18);
  -webkit-backdrop-filter: blur(4px);
  backdrop-filter: blur(4px);
  cursor: pointer;
  appearance: none;
  animation: tp-close-in 0.5s cubic-bezier(0.34, 1.4, 0.5, 1) 0.4s backwards;
  transition: background 0.25s ease, color 0.25s ease, transform 0.3s cubic-bezier(0.16, 1, 0.3, 1);
}
.tp-close:hover { background: rgba(10, 12, 20, 0.62); color: #fff; transform: rotate(90deg); }
.tp-close:active {
  transform: rotate(90deg) scale(0.86);
  background: linear-gradient(135deg, #F3C57E 0%, #E8B464 55%, #D49F4E 100%);
  color: #3A2708;
  border-color: rgba(255, 235, 200, 0.7);
  box-shadow: inset 0 1px 3px rgba(120, 82, 20, 0.35), 0 0 14px -2px rgba(232, 180, 100, 0.7);
  transition-duration: 90ms;
}
.tp-close:focus-visible { outline: 2px solid rgba(232, 180, 100, 0.8); outline-offset: 2px; }

@keyframes tp-close-in {
  0%   { opacity: 0; transform: scale(0.55) rotate(-40deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}

.tp-actions {
  position: absolute;
  left: 3.6%;
  bottom: calc(9% + 4px);
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 9px;
}

.tp-btn-go {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 160px;
  height: 42px;
  padding: 0 18px;
  font-family: 'Geist Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-size: 0.98rem;
  font-weight: 800;
  letter-spacing: 0.04em;
  white-space: nowrap;
  text-decoration: none;
  border-radius: 12px;
  overflow: hidden;
  color: #3A2708;
  border: 1px solid rgba(180, 128, 44, 0.55);
  background: linear-gradient(180deg, #F6CD86 0%, #E8B464 52%, #D49F4E 100%);
  text-shadow: 0 1px 0 rgba(255, 246, 226, 0.4);
  box-shadow:
    inset 0 1px 0 rgba(255, 250, 236, 0.95),
    inset 0 -2px 3px rgba(160, 110, 30, 0.28),
    0 1px 2px rgba(120, 82, 20, 0.25),
    0 8px 20px -8px rgba(201, 148, 60, 0.7);
  cursor: pointer;
  animation: tp-btn-in 0.5s cubic-bezier(0.34, 1.4, 0.5, 1) 0.34s backwards;
  transition:
    transform 0.3s cubic-bezier(0.16, 1, 0.3, 1),
    box-shadow 0.3s cubic-bezier(0.16, 1, 0.3, 1),
    border-color 0.3s ease;
}

@keyframes tp-btn-in {
  0%   { opacity: 0; transform: translateY(9px) scale(0.9); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}

.tp-btn-go::after {
  content: '';
  position: absolute;
  inset: 1px 1px auto 1px;
  height: 44%;
  border-radius: 11px 11px 45% 45%;
  background: linear-gradient(180deg, rgba(255, 252, 242, 0.75), rgba(255, 252, 242, 0));
  pointer-events: none;
  z-index: 1;
}

.tp-btn-go::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(105deg, transparent 32%,
    rgba(255, 255, 255, 0.55) 46%, rgba(255, 255, 255, 0.9) 50%,
    rgba(255, 255, 255, 0.55) 54%, transparent 68%);
  transform: translateX(-130%);
  pointer-events: none;
  z-index: 1;
}
.tp-btn-go:hover::before {
  transform: translateX(130%);
  transition: transform 0.7s cubic-bezier(0.22, 1, 0.36, 1);
}

.tp-btn-go:hover {
  transform: translateY(-1.5px);
  border-color: rgba(200, 145, 55, 0.7);
  box-shadow:
    inset 0 1px 0 rgba(255, 250, 236, 1),
    inset 0 -2px 3px rgba(160, 110, 30, 0.3),
    0 2px 4px rgba(120, 82, 20, 0.28),
    0 14px 30px -8px rgba(201, 148, 60, 0.78),
    0 0 22px -4px rgba(232, 180, 100, 0.6);
}
.tp-btn-go:active { transform: translateY(0) scale(0.965); }
.tp-btn-go:focus-visible { outline: 2px solid rgba(232, 180, 100, 0.7); outline-offset: 2px; }

.tp-btn-go > span { position: relative; z-index: 2; display: inline-flex; align-items: center; gap: 7px; }
.tp-arrow { transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1); }
.tp-btn-go:hover .tp-arrow { transform: translateX(3px); }

@media (max-width: 800px) {
  .tp-card { width: 100%; border-radius: 18px; }
}

@media (prefers-reduced-motion: reduce) {
  .tp-modal, .tp-card, .tp-btn-go, .tp-close, .tp-card::after { animation: none; }
  .tp-card::after { display: none; }
  .tp-card:hover { transform: none; }
  .tp-btn-go::before { display: none; }
  .tp-spark { display: none; }
}
`;
