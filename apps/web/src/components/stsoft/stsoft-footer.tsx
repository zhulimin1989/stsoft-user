import { platformBrandName } from "@/features/auth/auth-config";

const NAVY_DEEP = "#061626";
const CREAM_FAINT = "rgba(247, 245, 241, 0.42)";
const CREAM_LINE = "rgba(247, 245, 241, 0.10)";

export function STSoftFooter() {
  const brandName = platformBrandName();
  return (
    <footer
      className="stsoft-footer"
      style={{
        width: "100%",
        backgroundColor: NAVY_DEEP,
        color: CREAM_FAINT,
        padding: "14px 24px",
        borderTop: `1px solid ${CREAM_LINE}`,
        fontFamily: "'Geist Sans', sans-serif",
        fontSize: "12px",
        lineHeight: 1.4,
        letterSpacing: "0.005em",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "12px",
          minHeight: "20px",
        }}
      >
        <img
          src="/stsoft-logo-full-light.svg"
          alt={brandName}
          style={{
            height: "28px",
            width: "auto",
            display: "block",
            opacity: 0.95,
          }}
        />
        <span>© 2026. All rights reserved.</span>
      </div>
    </footer>
  );
}
