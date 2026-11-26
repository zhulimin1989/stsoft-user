import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  platformBrandName,
  platformHomeUrl,
  platformLogoUrl,
} from "@/features/auth/auth-config";

interface RaytoneNavigationProps {
  rightContent?: ReactNode;
  logoBadge?: ReactNode;
  alwaysSolid?: boolean;
  fullWidth?: boolean;
  logoHref?: string | null;
}

export function RaytoneNavigation({
  rightContent,
  logoBadge,
  alwaysSolid = true,
  fullWidth = true,
  logoHref,
}: RaytoneNavigationProps) {
  const isSolid = alwaysSolid;
  const brandName = platformBrandName();
  const resolvedLogoHref = logoHref ?? platformHomeUrl();
  const logoLinkStyle = {
    display: "inline-flex",
    alignItems: "center",
    textDecoration: "none",
  };
  const logoImage = (
    <img
      className="raytone-nav-logo"
      src={platformLogoUrl()}
      alt={brandName}
      style={{ height: "26px", width: "auto", display: "block" }}
    />
  );
  const logoLink = resolvedLogoHref ? (
    resolvedLogoHref.startsWith("http://") || resolvedLogoHref.startsWith("https://") ? (
      <a className="raytone-nav-logo-link" href={resolvedLogoHref} style={logoLinkStyle} aria-label={brandName}>
        {logoImage}
      </a>
    ) : (
      <Link className="raytone-nav-logo-link" to={resolvedLogoHref} style={logoLinkStyle} aria-label={brandName}>
        {logoImage}
      </Link>
    )
  ) : (
    <span className="raytone-nav-logo-link" style={logoLinkStyle}>
      {logoImage}
    </span>
  );

  return (
    <nav
      className="raytone-nav"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: "64px",
        zIndex: 100,
        background: isSolid ? "rgba(247, 245, 241, 0.72)" : "transparent",
        backdropFilter: isSolid ? "saturate(160%) blur(18px)" : "none",
        WebkitBackdropFilter: isSolid ? "saturate(160%) blur(18px)" : "none",
        borderBottom: isSolid ? "1px solid rgba(14, 42, 71, 0.06)" : "none",
        transition: "background 0.3s, backdrop-filter 0.3s",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        className="raytone-nav-inner"
        style={{
          position: "relative",
          width: "100%",
          maxWidth: fullWidth ? "none" : "1280px",
          height: "100%",
          padding: "0 32px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div className="raytone-nav-brand" style={{ display: "inline-flex", alignItems: "center", gap: "20px" }}>
          {logoLink}
          {logoBadge && (
            <span
              className="raytone-nav-badge"
              style={{
                display: "inline-flex",
                alignItems: "center",
                height: "24px",
                padding: "0 11px",
                borderRadius: "6px",
                background:
                  "linear-gradient(180deg, rgba(232, 180, 100, 0.18) 0%, rgba(232, 180, 100, 0.08) 100%)",
                border: "1px solid rgba(201, 148, 60, 0.32)",
                boxShadow:
                  "0 1px 2px rgba(201, 148, 60, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.55)",
                color: "#9A6F1E",
                fontFamily: "'Geist Sans', sans-serif",
                fontSize: "11px",
                fontWeight: 600,
                letterSpacing: "0.02em",
                lineHeight: 1,
                whiteSpace: "nowrap",
              }}
            >
              {logoBadge}
            </span>
          )}
        </div>

        {rightContent}
      </div>
    </nav>
  );
}
