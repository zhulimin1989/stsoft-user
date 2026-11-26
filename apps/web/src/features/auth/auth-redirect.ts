const DEFAULT_EXTERNAL_REDIRECT_ORIGINS = [
  "https://raytone.ai",
  "https://www.raytone.ai",
];

function configuredExternalRedirectOrigins(): Set<string> {
  const envOrigins =
    import.meta.env.VITE_ALLOWED_EXTERNAL_REDIRECT_ORIGINS ||
    import.meta.env.VITE_AUTH_REDIRECT_ORIGINS ||
    "";
  const origins = [
    ...DEFAULT_EXTERNAL_REDIRECT_ORIGINS,
    ...envOrigins.split(","),
  ]
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (import.meta.env.DEV) {
    origins.push("http://localhost:3000");
  }

  return new Set(origins);
}

export function getSafeAuthRedirect(value: string | null | undefined): string {
  if (value && value.startsWith("/") && !value.startsWith("//")) {
    return value;
  }
  if (!value) return "/activity";

  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return "/activity";
    }
    if (configuredExternalRedirectOrigins().has(url.origin)) {
      return url.toString();
    }
  } catch {
    return "/activity";
  }

  return "/activity";
}

export function isExternalAuthRedirect(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

