function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function renderInline(source: string): string {
  const escaped = escapeHtml(source);
  const withCode = escaped.replace(/`([^`]+)`/g, "<code>$1</code>");
  const withBold = withCode.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return withBold.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, (_match, label: string, href: string) => {
    const decodedHref = href.replace(/&amp;/g, "&");
    const safe = safeHref(decodedHref);
    if (!safe) return label;
    return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
}

export function renderAnnouncementMarkdown(source: string): string {
  const normalized = source.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  return normalized.split(/\n{2,}/).map((block) => {
    const lines = block.split("\n");
    if (lines.length > 0 && lines.every((line) => line.startsWith("- "))) {
      return `<ul>${lines.map((line) => `<li>${renderInline(line.slice(2))}</li>`).join("")}</ul>`;
    }
    return `<p>${lines.map((line) => renderInline(line)).join("<br>")}</p>`;
  }).join("");
}
