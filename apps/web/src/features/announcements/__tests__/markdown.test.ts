import { describe, expect, it } from "vitest";
import { renderAnnouncementMarkdown } from "../markdown";

describe("renderAnnouncementMarkdown", () => {
  it("escapes HTML and keeps safe markdown", () => {
    const html = renderAnnouncementMarkdown("请勿使用 <script>alert(1)</script>\n\n- **重要**\n- [文档](https://raytone.ai/docs)");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("<strong>重要</strong>");
    expect(html).toContain('href="https://raytone.ai/docs"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("does not turn javascript URLs into links", () => {
    const html = renderAnnouncementMarkdown("[x](javascript:alert(1))");
    expect(html).not.toContain("href=");
  });
});
