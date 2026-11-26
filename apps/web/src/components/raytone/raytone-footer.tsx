import { platformBrandName, platformLogoUrl } from "@/features/auth/auth-config";

const NAVY_DEEP = "#061626";
const CREAM_FAINT = "rgba(247, 245, 241, 0.42)";
const CREAM_LINE = "rgba(247, 245, 241, 0.10)";

export function RaytoneFooter() {
  const brandName = platformBrandName();
  return (
    <footer
      className="raytone-footer"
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
          src={platformLogoUrl()}
          alt={brandName}
          style={{
            height: "18px",
            width: "auto",
            display: "block",
            filter: "brightness(0) invert(1)",
            opacity: 0.9,
          }}
        />
        <span>© 2026. All rights reserved.</span>
      </div>
    </footer>
  );
}
