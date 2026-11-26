import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  applyBrand,
  getAuthConfig,
  getPublicApiBaseUrl,
  getPublicGatewayBaseUrl,
  isDomesticDeployment,
  type AuthProvider,
} from "@/features/auth/auth-config";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  Bot,
  ChevronDown,
  Code2,
  FileText,
  GitBranch,
  HelpCircle,
  KeyRound,
  LayoutGrid,
  ListChecks,
  Rocket,
  Route,
  Scale,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  WalletCards,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import apiReferenceEnHtml from "../content/api-reference/api-reference.en.html?raw";
import apiReferenceZhHtml from "../content/api-reference/api-reference.zh.html?raw";
import guideEnHtml from "../content/user-guide.en.html?raw";
import guideZhHtml from "../content/user-guide.zh.html?raw";
import modelTermsEnMarkdown from "../content/legal/model-terms.en.md?raw";
import modelTermsZhMarkdown from "../content/legal/model-terms.zh.md?raw";
import privacyEnMarkdown from "../content/legal/privacy.en.md?raw";
import privacyZhMarkdown from "../content/legal/privacy.zh.md?raw";
import privacyCnMarkdown from "../content/legal/privacy.cn.md?raw";
import faqEnMarkdown from "../content/user-guide-overrides/faq.en.md?raw";
import faqZhMarkdown from "../content/user-guide-overrides/faq.zh.md?raw";
import faqCnMarkdown from "../content/user-guide-overrides/faq.cn.md?raw";
import providerRoutingEnMarkdown from "../content/user-guide-overrides/provider-routing.en.md?raw";
import providerRoutingZhMarkdown from "../content/user-guide-overrides/provider-routing.zh.md?raw";
import termsEnMarkdown from "../content/legal/terms.en.md?raw";
import termsZhMarkdown from "../content/legal/terms.zh.md?raw";
import termsCnMarkdown from "../content/legal/terms.cn.md?raw";
import rechargeAgreementCnMarkdown from "../content/legal/recharge-agreement.cn.md?raw";
import subscriptionAgreementCnMarkdown from "../content/legal/subscription-agreement.cn.md?raw";
import cancellationAgreementCnMarkdown from "../content/legal/cancellation-agreement.cn.md?raw";
import { rewriteDocCurrencyPlaceholders } from "../docs-runtime";

type Lang = "zh" | "en";

interface LabeledText {
  zh: string;
  en: string;
}

interface SidebarItem {
  id: string;
  label: LabeledText;
  Icon: LucideIcon;
  // 仅国内版（logto）展示的条目，国际版（auth0）从侧栏过滤掉。
  domesticOnly?: boolean;
  // 仅国际版展示的条目，国内版（logto）从侧栏过滤掉。
  overseasOnly?: boolean;
}

interface SidebarGroup {
  id: string;
  label: LabeledText;
  Icon: LucideIcon;
  items: SidebarItem[];
}

interface TocItem {
  id: string;
  label: string;
  depth: 2 | 3;
}

interface MarkdownFootnote {
  id: string;
  lines: string[];
}

interface PreparedDocContent {
  html: string;
  tocItems: TocItem[];
  isLegalDoc: boolean;
  isApiReferenceDoc: boolean;
  isPlatformDoc: boolean;
}

const DOC_ASSET_PATH = "/doc-assets/roytone";

const CURRENT_DOC_MODEL_EXAMPLES = [
  ["claude-sonnet-4-6", "glm-5.1"],
  ["gpt-5.5", "kimi-k2.6"],
  ["glm-4.6", "glm-5.1"],
] as const;

function rewriteDocModelExamples(html: string) {
  return CURRENT_DOC_MODEL_EXAMPLES.reduce(
    (content, [staleModel, currentModel]) => content.split(staleModel).join(currentModel),
    html,
  );
}

const GUIDE_SOURCE_HTML = {
  zh: guideZhHtml,
  en: guideEnHtml,
} satisfies Record<Lang, string>;

const API_REFERENCE_SOURCE_HTML = {
  zh: apiReferenceZhHtml,
  en: apiReferenceEnHtml,
} satisfies Record<Lang, string>;

const PLATFORM_DOC_FILES = import.meta.glob("../content/platform-docs/**/*.md", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

function platformDoc(path: string) {
  return PLATFORM_DOC_FILES[`../content/platform-docs/${path}`] ?? "";
}

const PLATFORM_DOC_MARKDOWN_BY_ID: Record<string, string> = {
  intro: platformDoc("01 使用指南/01 开始使用/01 平台简介.md"),
  "getting-started": platformDoc("01 使用指南/01 开始使用/02 快速开始.md"),
  "apikey-prog": platformDoc("01 使用指南/02 账号与计费/01 API Key 管理.md"),
  workspaces: platformDoc("01 使用指南/02 账号与计费/02 工作区与成员.md"),
  billing: platformDoc("01 使用指南/02 账号与计费/03 充值与计费.md"),
  invoices: platformDoc("01 使用指南/02 账号与计费/04 发票.md"),
  troubleshooting: platformDoc("01 使用指南/03 稳定与限制/01 故障处理与重试.md"),
  reliability: platformDoc("01 使用指南/03 稳定与限制/02 服务稳定性建议.md"),
  "rate-limits": platformDoc("01 使用指南/03 稳定与限制/03 速率限制.md"),
  faq: platformDoc("01 使用指南/04 常见问题.md"),
  "api-overview": platformDoc("02 API 手册/01 概览.md"),
  "api-chat-completions": platformDoc("02 API 手册/02 Chat Completions.md"),
  "api-messages": platformDoc("02 API 手册/03 Messages.md"),
  "api-responses": platformDoc("02 API 手册/04 Responses.md"),
  "api-models": platformDoc("02 API 手册/06 模型.md"),
  "api-list-models": platformDoc("02 API 手册/07 获取模型列表.md"),
  "api-tools": platformDoc("02 API 手册/08 工具调用.md"),
  "api-image-input": platformDoc("02 API 手册/09 图片输入.md"),
  "api-video-input": platformDoc("02 API 手册/10 视频输入.md"),
  "api-streaming": platformDoc("02 API 手册/11 流式输出.md"),
  "api-errors": platformDoc("02 API 手册/12 错误码.md"),
  "tool-claude-code": platformDoc("03 接入示例/01 Claude Code.md"),
  "tool-codex": platformDoc("03 接入示例/02 Codex.md"),
  "tool-openclaw": platformDoc("03 接入示例/03 OpenClaw.md"),
  "tool-cherrystudio": platformDoc("03 接入示例/04 CherryStudio.md"),
  "tool-cline": platformDoc("03 接入示例/05 Cline.md"),
  "tool-zcode": platformDoc("03 接入示例/06 ZCode.md"),
  "tool-trae": platformDoc("03 接入示例/07 TRAE.md"),
  "tool-openai-sdk": platformDoc("03 接入示例/08 OpenAI SDK 迁移.md"),
  "tool-qclaw": platformDoc("03 接入示例/09 QClaw.md"),
  "tool-hermes": platformDoc("03 接入示例/10 Hermes.md"),
};

// 法务文档：zh/en = 国际版（中文翻译 / 英文）；cn = 国内版（大陆，按登录身份源 logto 展示）。
// recharge-agreement（充值协议）是国内独有（人民币/微信支付宝/实名/深圳法院），仅提供 cn，
// 仅国内版（logto）展示：进法务侧栏 + 充值页内链；国际版（auth0）无对应文件、侧栏过滤掉。
type LegalDocSource = { zh?: string; en?: string; cn?: string };
const LEGAL_SOURCE_MARKDOWN: Record<string, LegalDocSource> = {
  "terms-of-service": {
    zh: termsZhMarkdown,
    en: termsEnMarkdown,
    cn: termsCnMarkdown,
  },
  "privacy-policy": {
    zh: privacyZhMarkdown,
    en: privacyEnMarkdown,
    cn: privacyCnMarkdown,
  },
  "model-terms": {
    zh: modelTermsZhMarkdown,
    en: modelTermsEnMarkdown,
  },
  "recharge-agreement": {
    cn: rechargeAgreementCnMarkdown,
  },
  "subscription-agreement": {
    cn: subscriptionAgreementCnMarkdown,
  },
  "cancellation-agreement": {
    cn: cancellationAgreementCnMarkdown,
  },
};

// guide section 内容覆盖：常规按 lang(zh/en)；如某 section 提供 cn 变体，国内版（logto）优先用 cn。
type GuideOverrideSource = { zh?: string; en?: string; cn?: string };
const GUIDE_SECTION_OVERRIDE_MARKDOWN: Partial<Record<string, GuideOverrideSource>> = {
  routing: {
    zh: providerRoutingZhMarkdown,
    en: providerRoutingEnMarkdown,
  },
  faq: {
    zh: faqZhMarkdown,
    en: faqEnMarkdown,
    cn: faqCnMarkdown,
  },
};

function sanitizeGuideSectionHtml(html: string) {
  return rewriteDocModelExamples(html
    .replace(/<div class="page-breadcrumb">[\s\S]*?<\/div>\s*/g, "")
    .replace(/<h1 class="page-title">[\s\S]*?<\/h1>\s*/g, "")
    .replace(/\sonclick="[^"]*"/g, "")
    .replace(/src="images\//g, `src="${DOC_ASSET_PATH}/`)
    .replace(/<button class="copy-btn"/g, '<button type="button" class="copy-btn"')
    .replace(/<button class="tab-btn/g, '<button type="button" class="tab-btn'));
}

function extractGuideSectionHtml(html: string, sectionId: string) {
  const match = html.match(new RegExp(`<section\\s+id="${sectionId}"[^>]*>([\\s\\S]*?)<\\/section>`));
  return sanitizeGuideSectionHtml(match?.[1] ?? "");
}

function sanitizeApiReferenceHtml(html: string) {
  const mainMatch =
    html.match(/<main\s+class="content"\s+id="mainContent">([\s\S]*?)<div\s+class="section-footer"/) ??
    html.match(/<main\s+class="content"\s+id="mainContent">([\s\S]*?)<\/main>/);
  const content = mainMatch?.[1] ?? "";

  return rewriteDocModelExamples(content
    .replace(/<h1([^>]*)>/g, "<h2$1>")
    .replace(/<\/h1>/g, "</h2>")
    .replace(/\sonclick="[^"]*"/g, "")
    .replace(/\sstyle="[^"]*"/g, "")
    .replace(/<script[\s\S]*?<\/script>/g, ""));
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function textFromHtml(value: string) {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function markdownFootnoteDomId(value: string) {
  return value.replace(/[^A-Za-z0-9_-]/g, "-") || "note";
}

function trimBlankLines(lines: string[]) {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  return lines.slice(start, end);
}

function extractMarkdownFootnotes(markdown: string) {
  const sourceLines = markdown.split("\n");
  const contentLines: string[] = [];
  const footnotes: MarkdownFootnote[] = [];
  let index = 0;

  while (index < sourceLines.length) {
    const definition = sourceLines[index].match(/^\[\^([A-Za-z0-9_-]+)\]:\s*(.*)$/);
    if (!definition) {
      contentLines.push(sourceLines[index]);
      index += 1;
      continue;
    }

    const [, id, firstLine] = definition;
    const lines = firstLine ? [firstLine] : [];
    index += 1;

    while (index < sourceLines.length) {
      const next = sourceLines[index];
      if (/^\[\^[A-Za-z0-9_-]+\]:\s*/.test(next)) break;

      if (!next.trim()) {
        const following = sourceLines[index + 1] ?? "";
        if (!following.trim() || /^(?: {4}|\t)/.test(following)) {
          lines.push("");
          index += 1;
          continue;
        }
        break;
      }

      if (/^(?: {4}|\t)/.test(next)) {
        lines.push(next.replace(/^(?: {4}|\t)/, ""));
        index += 1;
        continue;
      }

      break;
    }

    footnotes.push({ id, lines: trimBlankLines(lines) });
  }

  return { markdown: contentLines.join("\n"), footnotes };
}

function renderMarkdownInline(value: string) {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[\^([A-Za-z0-9_-]+)\]/g, (_match, label: string) => {
      const id = markdownFootnoteDomId(label);
      return `<sup class="markdown-footnote-ref" id="fnref-${id}"><a href="#fn-${id}">${label}</a></sup>`;
    })
    .replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_match, label: string, href: string) => {
      const markdownHref = href.trim();
      const resolvedHref = markdownHref.endsWith("充值协议（中文）.md")
        ? "/docs/recharge-agreement"
        : markdownHref || (label.includes("Model Terms") || label.includes("模型条款") ? "/docs/model-terms" : "#");
      const safeHref = escapeHtml(resolvedHref);
      const externalAttrs = resolvedHref.startsWith("/") ? "" : ' target="_blank" rel="noreferrer"';
      return `<a href="${safeHref}"${externalAttrs}>${label}</a>`;
    })
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, label?: string) => {
      const text = label?.trim() || target.trim();
      const docId = PLATFORM_DOC_ID_BY_WIKI_TITLE[target.trim()];
      if (!docId) return escapeHtml(text);
      return `<a href="/docs/${DOC_SLUG_BY_ID[docId]}">${escapeHtml(text)}</a>`;
    });
}

function isMarkdownTableDivider(line: string) {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line.trim());
}

function markdownTableCells(line: string) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderMarkdownTable(lines: string[]) {
  const [headerLine, , ...bodyLines] = lines;
  const headers = markdownTableCells(headerLine);
  const rows = bodyLines.map(markdownTableCells);
  return [
    "<table><thead><tr>",
    headers.map((cell) => `<th>${renderMarkdownInline(cell)}</th>`).join(""),
    "</tr></thead><tbody>",
    rows
      .map((row) => `<tr>${row.map((cell) => `<td>${renderMarkdownInline(cell)}</td>`).join("")}</tr>`)
      .join(""),
    "</tbody></table>",
  ].join("");
}

function renderFootnoteContent(lines: string[], id: string, lang: Lang) {
  const html: string[] = [];
  const backLabel = lang === "zh" ? "返回正文" : "Back";
  const backLink = `<a class="markdown-footnote-backref" href="#fnref-${markdownFootnoteDomId(id)}">${backLabel}</a>`;
  let index = 0;

  while (index < lines.length) {
    const trimmed = lines[index].trim();
    if (!trimmed) {
      index += 1;
      continue;
    }

    if (trimmed.startsWith("|") && isMarkdownTableDivider(lines[index + 1] ?? "")) {
      const tableLines = [trimmed, lines[index + 1].trim()];
      index += 2;
      while (index < lines.length && lines[index].trim().startsWith("|")) {
        tableLines.push(lines[index].trim());
        index += 1;
      }
      html.push(renderMarkdownTable(tableLines));
      continue;
    }

    const paragraphLines = [trimmed];
    index += 1;
    while (index < lines.length) {
      const next = lines[index].trim();
      if (!next || (next.startsWith("|") && isMarkdownTableDivider(lines[index + 1] ?? ""))) break;
      paragraphLines.push(next);
      index += 1;
    }
    html.push(`<p>${renderMarkdownInline(paragraphLines.join(" "))}</p>`);
  }

  if (html.length === 0) return backLink;
  if (html[html.length - 1].endsWith("</p>")) {
    html[html.length - 1] = html[html.length - 1].replace(/<\/p>$/, `${backLink}</p>`);
  } else {
    html.push(`<p>${backLink}</p>`);
  }
  return html.join("\n");
}

function renderMarkdownFootnotes(footnotes: MarkdownFootnote[], lang: Lang) {
  if (!footnotes.length) return "";
  return [
    '<section class="markdown-footnotes">',
    "<hr />",
    "<ol>",
    footnotes
      .map((footnote) => {
        const id = markdownFootnoteDomId(footnote.id);
        return `<li id="fn-${id}">${renderFootnoteContent(footnote.lines, footnote.id, lang)}</li>`;
      })
      .join(""),
    "</ol>",
    "</section>",
  ].join("\n");
}

function renderContentMarkdown(markdown: string, lang: Lang) {
  const { markdown: contentMarkdown, footnotes } = extractMarkdownFootnotes(markdown.replace(/\r\n/g, "\n"));
  const lines = contentMarkdown.split("\n");
  const html: string[] = [];
  let index = 0;
  let firstContentSeen = false;
  let listType: "ul" | "ol" | null = null;
  const copyLabel = lang === "zh" ? "复制" : "Copy";

  function closeList() {
    if (!listType) return;
    html.push(`</${listType}>`);
    listType = null;
  }

  function nextNonBlankLine(start: number) {
    for (let cursor = start; cursor < lines.length; cursor += 1) {
      if (lines[cursor].trim()) return lines[cursor].trim();
    }
    return "";
  }

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      const next = nextNonBlankLine(index + 1);
      const continuesList =
        (listType === "ul" && /^-\s+/.test(next)) ||
        (listType === "ol" && /^\d+\.\s+/.test(next));
      if (!continuesList) closeList();
      index += 1;
      continue;
    }

    const fence = trimmed.match(/^```([A-Za-z0-9_-]+)?\s*$/);
    if (fence) {
      closeList();
      const languageClass = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : "";
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      html.push(
        `<div class="standalone-code"><button type="button" class="copy-btn">${copyLabel}</button><pre><code${languageClass}>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`,
      );
      firstContentSeen = true;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      closeList();
      html.push("<hr />");
      index += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      closeList();
      const quoteLines: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith(">")) {
        quoteLines.push(lines[index].trim().replace(/^>\s?/, ""));
        index += 1;
      }
      const quote = quoteLines.join(" ");
      const securityNotice = quote.match(/^\*\*(安全提示|Security Notice)\*\*[：:]\s*(.+)$/);
      if (securityNotice) {
        html.push([
          '<blockquote class="api-doc-security-notice">',
          '<div class="api-doc-security-notice-content">',
          `<strong class="api-doc-security-notice-title">${escapeHtml(securityNotice[1])}</strong>`,
          `<p>${renderMarkdownInline(securityNotice[2])}</p>`,
          "</div>",
          "</blockquote>",
        ].join(""));
      } else {
        html.push(`<blockquote><p>${renderMarkdownInline(quote)}</p></blockquote>`);
      }
      firstContentSeen = true;
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeList();
      if (!firstContentSeen) {
        firstContentSeen = true;
        index += 1;
        continue;
      }
      const level = Math.min(Math.max(heading[1].length, 2), 4);
      html.push(`<h${level}>${renderMarkdownInline(heading[2])}</h${level}>`);
      firstContentSeen = true;
      index += 1;
      continue;
    }

    if (trimmed.startsWith("|") && isMarkdownTableDivider(lines[index + 1] ?? "")) {
      closeList();
      const tableLines = [trimmed, lines[index + 1].trim()];
      index += 2;
      while (index < lines.length && lines[index].trim().startsWith("|")) {
        tableLines.push(lines[index].trim());
        index += 1;
      }
      html.push(renderMarkdownTable(tableLines));
      firstContentSeen = true;
      continue;
    }

    const unordered = trimmed.match(/^-\s+(.+)$/);
    if (unordered) {
      if (listType !== "ul") {
        closeList();
        html.push("<ul>");
        listType = "ul";
      }
      html.push(`<li>${renderMarkdownInline(unordered[1])}</li>`);
      firstContentSeen = true;
      index += 1;
      continue;
    }

    const ordered = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (ordered) {
      if (listType !== "ol") {
        closeList();
        html.push(`<ol start="${ordered[1]}">`);
        listType = "ol";
      }
      html.push(`<li>${renderMarkdownInline(ordered[2])}</li>`);
      firstContentSeen = true;
      index += 1;
      continue;
    }

    closeList();
    const paragraphLines = [trimmed];
    index += 1;
    while (index < lines.length) {
      const next = lines[index].trim();
      if (
        !next ||
        /^```/.test(next) ||
        /^---+$/.test(next) ||
        /^>\s?/.test(next) ||
        /^#{1,6}\s+/.test(next) ||
        /^-\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        (next.startsWith("|") && isMarkdownTableDivider(lines[index + 1] ?? ""))
      ) {
        break;
      }
      paragraphLines.push(next);
      index += 1;
    }
    html.push(`<p>${renderMarkdownInline(paragraphLines.join(" "))}</p>`);
    firstContentSeen = true;
  }

  closeList();
  const footnotesHtml = renderMarkdownFootnotes(footnotes, lang);
  if (footnotesHtml) html.push(footnotesHtml);
  return html.join("\n");
}

const UI_TEXT = {
  zh: {
    docsTitle: "文档",
    breadcrumb: "平台文档",
    title: "Token Platform 用户指南",
    subtitle: "从统一模型网关、API Key、额度到常用工具接入，按新版用户指南展示。",
    onThisPage: "本页内容",
    pagePicker: "选择文档页面",
    pageNavigation: "文档翻页",
    previousPage: "上一篇",
    nextPage: "下一篇",
    updatedAt: "更新时间：2026 年 8 月 14 日",
  },
  en: {
    docsTitle: "Docs",
    breadcrumb: "User Guide",
    title: "Token Platform User Guide",
    subtitle:
      "Use the updated guide for the model gateway, API keys, billing, and common tool integrations.",
    onThisPage: "On this page",
    pagePicker: "Select a document page",
    pageNavigation: "Document pagination",
    previousPage: "Previous",
    nextPage: "Next",
    updatedAt: "Updated: August 14, 2026",
  },
} satisfies Record<Lang, Record<string, string>>;

const SIDEBAR_GROUPS: SidebarGroup[] = [
  {
    id: "quick-start",
    label: { zh: "快速开始", en: "Quick Start" },
    Icon: Rocket,
    items: [
      { id: "intro", label: { zh: "平台简介", en: "Overview" }, Icon: BookOpen },
      { id: "getting-started", label: { zh: "快速开始", en: "Quick Start" }, Icon: Rocket, domesticOnly: true },
      { id: "api-reference", label: { zh: "API 参考", en: "API Reference" }, Icon: Code2, overseasOnly: true },
    ],
  },
  {
    id: "account-billing",
    label: { zh: "账号与计费", en: "Account & Billing" },
    Icon: WalletCards,
    items: [
      { id: "apikey-prog", label: { zh: "API Key 管理", en: "API Key Management" }, Icon: KeyRound },
      { id: "workspaces", label: { zh: "工作区与成员", en: "Workspaces & Members" }, Icon: LayoutGrid, domesticOnly: true },
      { id: "billing", label: { zh: "充值与计费", en: "Credits & Billing" }, Icon: WalletCards, domesticOnly: true },
      { id: "invoices", label: { zh: "发票", en: "Invoices" }, Icon: FileText, domesticOnly: true },
    ],
  },
  {
    id: "stability",
    label: { zh: "稳定与限制", en: "Reliability" },
    Icon: ShieldCheck,
    items: [
      { id: "troubleshooting", label: { zh: "故障处理与重试", en: "Errors & Retries" }, Icon: Wrench, domesticOnly: true },
      { id: "reliability", label: { zh: "服务稳定性建议", en: "Reliability Guide" }, Icon: ShieldCheck, domesticOnly: true },
      { id: "rate-limits", label: { zh: "速率限制", en: "Rate Limits" }, Icon: BarChart3, domesticOnly: true },
      { id: "streaming", label: { zh: "流式输出", en: "Streaming" }, Icon: TerminalSquare, overseasOnly: true },
      { id: "routing", label: { zh: "模型路由", en: "Model Routing" }, Icon: Route, overseasOnly: true },
      { id: "fallbacks", label: { zh: "模型故障转移", en: "Model Fallbacks" }, Icon: GitBranch, overseasOnly: true },
    ],
  },
  {
    id: "api-manual",
    label: { zh: "API 手册", en: "API Reference" },
    Icon: Code2,
    items: [
      { id: "api-overview", label: { zh: "概览", en: "Overview" }, Icon: BookOpen, domesticOnly: true },
      { id: "api-chat-completions", label: { zh: "Chat Completions", en: "Chat Completions" }, Icon: Code2, domesticOnly: true },
      { id: "api-messages", label: { zh: "Messages", en: "Messages" }, Icon: Code2, domesticOnly: true },
      { id: "api-responses", label: { zh: "Responses", en: "Responses" }, Icon: Code2, domesticOnly: true },
      { id: "api-models", label: { zh: "模型", en: "Models" }, Icon: Sparkles, domesticOnly: true },
      { id: "api-list-models", label: { zh: "获取模型列表", en: "List Models" }, Icon: ListChecks, domesticOnly: true },
      { id: "api-tools", label: { zh: "工具调用", en: "Tool Calling" }, Icon: Wrench, domesticOnly: true },
      { id: "api-image-input", label: { zh: "图片输入", en: "Image Input" }, Icon: FileText, domesticOnly: true },
      { id: "api-video-input", label: { zh: "视频输入", en: "Video Input" }, Icon: FileText, domesticOnly: true },
      { id: "api-streaming", label: { zh: "流式输出", en: "Streaming" }, Icon: TerminalSquare, domesticOnly: true },
      { id: "api-errors", label: { zh: "错误码", en: "Error Codes" }, Icon: HelpCircle, domesticOnly: true },
      { id: "models-api", label: { zh: "模型", en: "Models" }, Icon: Sparkles, overseasOnly: true },
      { id: "credits-billing", label: { zh: "额度", en: "Credits & Billing" }, Icon: WalletCards, overseasOnly: true },
      { id: "usage-stats", label: { zh: "用量统计", en: "Usage Analytics" }, Icon: BarChart3, overseasOnly: true },
    ],
  },
  {
    id: "integrations",
    label: { zh: "接入示例", en: "Integration Examples" },
    Icon: Code2,
    items: [
      { id: "tool-claude-code", label: { zh: "Claude Code", en: "Claude Code" }, Icon: TerminalSquare },
      { id: "tool-codex", label: { zh: "Codex", en: "Codex" }, Icon: Bot },
      { id: "tool-openclaw", label: { zh: "OpenClaw", en: "OpenClaw" }, Icon: Code2 },
      { id: "tool-cherrystudio", label: { zh: "CherryStudio", en: "CherryStudio" }, Icon: LayoutGrid },
      { id: "tool-cline", label: { zh: "Cline", en: "Cline" }, Icon: Wrench },
      { id: "tool-zcode", label: { zh: "ZCode", en: "ZCode" }, Icon: Code2, domesticOnly: true },
      { id: "tool-trae", label: { zh: "TRAE", en: "TRAE" }, Icon: Code2, domesticOnly: true },
      { id: "tool-openai-sdk", label: { zh: "OpenAI SDK 迁移", en: "OpenAI SDK Migration" }, Icon: GitBranch, domesticOnly: true },
      { id: "tool-qclaw", label: { zh: "QClaw", en: "QClaw" }, Icon: Bot, domesticOnly: true },
      { id: "tool-hermes", label: { zh: "Hermes", en: "Hermes" }, Icon: TerminalSquare, domesticOnly: true },
      { id: "tool-gemini", label: { zh: "Gemini CLI", en: "Gemini CLI" }, Icon: Sparkles, overseasOnly: true },
      { id: "tool-cursor", label: { zh: "Cursor", en: "Cursor" }, Icon: Wrench, overseasOnly: true },
      { id: "tool-dify", label: { zh: "Dify", en: "Dify" }, Icon: ListChecks, overseasOnly: true },
    ],
  },
  {
    id: "help",
    label: { zh: "帮助", en: "Help" },
    Icon: HelpCircle,
    items: [{ id: "faq", label: { zh: "常见问题", en: "FAQ" }, Icon: HelpCircle }],
  },
  {
    id: "legal",
    label: { zh: "协议与政策", en: "Legal" },
    Icon: Scale,
    items: [
      { id: "terms-of-service", label: { zh: "服务条款", en: "Terms of Service" }, Icon: FileText },
      { id: "privacy-policy", label: { zh: "隐私政策", en: "Privacy Policy" }, Icon: ShieldCheck },
      { id: "model-terms", label: { zh: "模型条款", en: "Model Terms" }, Icon: Scale },
      { id: "recharge-agreement", label: { zh: "充值协议", en: "Recharge Agreement" }, Icon: WalletCards, domesticOnly: true },
      { id: "subscription-agreement", label: { zh: "订阅及自动续费协议", en: "Subscription Agreement" }, Icon: FileText, domesticOnly: true },
      { id: "cancellation-agreement", label: { zh: "注销协议", en: "Cancellation Agreement" }, Icon: ShieldCheck, domesticOnly: true },
    ],
  },
];

const SIDEBAR_ITEMS = SIDEBAR_GROUPS.flatMap((group) => group.items);
const DEFAULT_DOC_ID = "intro";

const DOC_SLUG_BY_ID: Record<string, string> = {
  intro: "overview",
  "getting-started": "getting-started",
  "api-reference": "api-reference",
  "apikey-prog": "api-keys",
  workspaces: "workspaces",
  billing: "billing",
  invoices: "invoices",
  troubleshooting: "troubleshooting",
  reliability: "reliability",
  "rate-limits": "rate-limits",
  "api-overview": "api-overview",
  "api-chat-completions": "chat-completions",
  "api-messages": "messages",
  "api-responses": "responses",
  "api-models": "api-models",
  "api-list-models": "list-models",
  "api-tools": "tool-calling",
  "api-image-input": "image-input",
  "api-video-input": "video-input",
  "api-streaming": "api-streaming",
  "api-errors": "error-codes",
  "models-api": "models",
  "credits-billing": "credits-billing",
  streaming: "streaming",
  routing: "model-routing",
  fallbacks: "model-fallbacks",
  "usage-stats": "usage",
  "tool-claude-code": "claude-code",
  "tool-codex": "codex",
  "tool-openclaw": "openclaw",
  "tool-gemini": "gemini-cli",
  "tool-cursor": "cursor",
  "tool-cline": "cline",
  "tool-cherrystudio": "cherrystudio",
  "tool-zcode": "zcode",
  "tool-trae": "trae",
  "tool-openai-sdk": "openai-sdk-migration",
  "tool-qclaw": "qclaw",
  "tool-hermes": "hermes",
  "tool-dify": "dify",
  faq: "faq",
  "terms-of-service": "terms-of-service",
  "privacy-policy": "privacy-policy",
  "model-terms": "model-terms",
  "recharge-agreement": "recharge-agreement",
  "subscription-agreement": "subscription-agreement",
  "cancellation-agreement": "cancellation-agreement",
};

const DOC_ID_BY_SLUG: Record<string, string> = {
  ...Object.fromEntries(Object.entries(DOC_SLUG_BY_ID).map(([id, slug]) => [slug, id])),
  "sign-up-login": "intro",
};

const PLATFORM_DOC_ID_BY_WIKI_TITLE: Record<string, string> = {
  "01 API Key 管理": "apikey-prog",
  "01 Claude Code": "tool-claude-code",
  "01 故障处理与重试": "troubleshooting",
  "02 Chat Completions": "api-chat-completions",
  "02 Codex": "tool-codex",
  "03 充值与计费": "billing",
  "03 速率限制": "rate-limits",
  "04 发票": "invoices",
  "06 模型": "api-models",
  "09 图片输入": "api-image-input",
  "10 视频输入": "api-video-input",
  "11 流式输出": "api-streaming",
  "12 错误码": "api-errors",
};

const GUIDE_SECTION_SOURCE_ID_BY_DOC_ID: Record<string, string> = {
  intro: "intro",
  "api-reference": "api-reference",
  "apikey-prog": "apikey-prog",
  "models-api": "models-api",
  "credits-billing": "credits-billing",
  streaming: "streaming",
  routing: "routing",
  fallbacks: "fallbacks",
  "usage-stats": "usage-stats",
  "tool-claude-code": "tool-claude-code",
  "tool-codex": "tool-codex",
  "tool-openclaw": "tool-openclaw",
  "tool-gemini": "tool-gemini",
  "tool-cursor": "tool-cursor",
  "tool-cline": "tool-cline",
  "tool-cherrystudio": "tool-cherrystudio",
  "tool-dify": "tool-dify",
  faq: "faq",
};

function renderGuideSectionHtml(lang: Lang, docId: string, sourceId: string) {
  if (docId === "api-reference") {
    return sanitizeApiReferenceHtml(API_REFERENCE_SOURCE_HTML[lang]);
  }

  const overrideMarkdown = GUIDE_SECTION_OVERRIDE_MARKDOWN[docId]?.[lang];
  if (overrideMarkdown) {
    return renderContentMarkdown(overrideMarkdown, lang);
  }

  return extractGuideSectionHtml(GUIDE_SOURCE_HTML[lang], sourceId);
}

const GUIDE_SECTION_HTML_BY_LANG: Record<Lang, Record<string, string>> = {
  zh: Object.fromEntries(
    Object.entries(GUIDE_SECTION_SOURCE_ID_BY_DOC_ID).map(([docId, sourceId]) => [
      docId,
      renderGuideSectionHtml("zh", docId, sourceId),
    ]),
  ),
  en: Object.fromEntries(
    Object.entries(GUIDE_SECTION_SOURCE_ID_BY_DOC_ID).map(([docId, sourceId]) => [
      docId,
      renderGuideSectionHtml("en", docId, sourceId),
    ]),
  ),
};

// 国内版（cn）guide section HTML：仅含提供了 cn override 的 docId（如 FAQ）。
// 按中文渲染（cn 内容本身是中文）。其余 docId 由 sourceHtmlForDoc 回退到 zh。
const GUIDE_SECTION_HTML_CN: Record<string, string> = Object.fromEntries(
  Object.entries(GUIDE_SECTION_OVERRIDE_MARKDOWN).flatMap(([docId, source]) => {
    const cn = source?.cn;
    return cn ? ([[docId, renderContentMarkdown(cn, "zh")]] as const) : [];
  }),
);

const LEGAL_SECTION_HTML_BY_LANG: Record<Lang, Record<string, string>> = {
  zh: Object.fromEntries(
    Object.entries(LEGAL_SOURCE_MARKDOWN).map(([docId, source]) => [docId, source.zh ? renderContentMarkdown(source.zh, "zh") : ""]),
  ),
  en: Object.fromEntries(
    Object.entries(LEGAL_SOURCE_MARKDOWN).map(([docId, source]) => [docId, source.en ? renderContentMarkdown(source.en, "en") : ""]),
  ),
};

// 国内版（cn）法务 HTML：仅含提供了 cn 的文档（服务条款 / 隐私政策）。
const LEGAL_SECTION_HTML_CN: Record<string, string> = Object.fromEntries(
  Object.entries(LEGAL_SOURCE_MARKDOWN).flatMap(([docId, source]) => {
    const cn = source.cn;
    return cn ? ([[docId, renderContentMarkdown(cn, "zh")]] as const) : [];
  }),
);

const DOC_PAGE_SUBTITLES: Record<string, LabeledText> = {
  intro: {
    zh: "了解 Token Platform 如何用统一 OpenAI 兼容网关管理模型接入、路由、计费、观测与第三方工具。",
    en: "Learn how Token Platform unifies model access, routing, billing, observability, and tool integrations through one OpenAI-compatible gateway.",
  },
  "api-reference": {
    zh: "查看 OpenAI、Anthropic 与 Responses 兼容端点、请求字段、响应结构和错误码。",
    en: "Review OpenAI, Anthropic, and Responses-compatible endpoints, request fields, response schemas, and error codes.",
  },
  "apikey-prog": {
    zh: "获取 API Key，并按客户、环境、团队或模型白名单拆分访问权限与成本。",
    en: "Get an API key and isolate access, cost, environments, teams, or model allowlists.",
  },
  "models-api": {
    zh: "通过控制台或登录态目录接口查看 modelName、能力标签、价格和上下文窗口信息。",
    en: "Use the console or authenticated catalog API to inspect modelName, capability tags, pricing, and context metadata.",
  },
  "credits-billing": {
    zh: "了解 API 使用额度、购买流程、1 年有效期和支付方式。",
    en: "Understand API usage credits, purchase flow, 1-year validity, and payment methods.",
  },
  streaming: {
    zh: "使用 SSE 流式响应降低感知延迟，并正确解析 chunk 与 [DONE]。",
    en: "Use SSE streaming to reduce perceived latency and parse chunks and [DONE] correctly.",
  },
  routing: {
    zh: "了解平台如何执行负载均衡、故障切换、速率限制和数据安全控制。",
    en: "Understand load balancing, failover, rate limiting, and data security behavior.",
  },
  fallbacks: {
    zh: "了解上游异常、超时或限速时的 Fallback、熔断恢复与 503 处理方式。",
    en: "Understand fallback, circuit recovery, and 503 handling when upstreams fail, time out, or rate-limit.",
  },
  "usage-stats": {
    zh: "按时间、API Key 和模型查看 Token、调用数、费用与排行。",
    en: "Analyze tokens, requests, cost, and rankings by time range, API key, and model.",
  },
  "tool-claude-code": {
    zh: "配置 Claude Code 通过 Token Platform 调用平台模型。",
    en: "Configure Claude Code to call platform models through Token Platform.",
  },
  "tool-codex": {
    zh: "配置 Codex CLI 使用 Token Platform 自定义模型提供商。",
    en: "Configure Codex CLI to use Token Platform as a custom model provider.",
  },
  "tool-openclaw": {
    zh: "配置 OpenClaw 通过 Token Platform 统一调用模型。",
    en: "Configure OpenClaw to call models through Token Platform.",
  },
  "tool-gemini": {
    zh: "仅在实时目录与端点均兼容时配置 Gemini CLI。",
    en: "Configure Gemini CLI only when the live catalog and endpoint are compatible.",
  },
  "tool-cursor": {
    zh: "在 Cursor 中接入 OpenAI 兼容模型。",
    en: "Connect Cursor to OpenAI-compatible models.",
  },
  "tool-cline": {
    zh: "在 Cline 中配置 OpenAI 兼容或 OpenRouter 风格接入。",
    en: "Configure Cline through OpenAI-compatible or OpenRouter-style settings.",
  },
  "tool-cherrystudio": {
    zh: "在 CherryStudio 中添加 Token Platform 自定义服务商。",
    en: "Add Token Platform as a custom provider in CherryStudio.",
  },
  "tool-dify": {
    zh: "在 Dify 中通过 OpenAI 兼容插件接入 Token Platform。",
    en: "Connect Dify to Token Platform through an OpenAI-compatible provider plugin.",
  },
  faq: {
    zh: "查看 Key 泄露、模型 ID、鉴权、404、429 与支付到账等常见问题。",
    en: "Find answers about leaked keys, model IDs, authentication, 404, 429, and payment posting.",
  },
  "terms-of-service": {
    zh: "查看 {{brand}} 平台服务使用、账户、付款、模型访问、用户内容、责任限制和争议解决条款。",
    en: "Review Raytone platform terms covering service use, accounts, payments, model access, user content, liability, and disputes.",
  },
  "privacy-policy": {
    zh: "了解 {{brand}} 如何收集、使用、披露、保留和保护个人数据，以及用户可行使的隐私权利。",
    en: "Understand how Raytone collects, uses, discloses, retains, and protects personal data, and the privacy rights available to users.",
  },
  "model-terms": {
    zh: "查看 {{brand}} 平台所接入模型 Provider 的官方服务条款链接。",
    en: "View official service terms for model providers available through the Raytone platform.",
  },
  "recharge-agreement": {
    zh: "了解 {{brand}} 平台充值余额、赠送余额、发票、退款与争议解决的规则。",
    en: "Understand Raytone recharge balance, bonus balance, invoicing, refunds, and dispute resolution.",
  },
  "subscription-agreement": {
    zh: "了解 {{brand}} 平台订阅服务的自动续费规则、取消方式与扣费说明。",
    en: "Learn about auto-renewal rules, cancellation methods, and billing for Raytone subscription services.",
  },
  "cancellation-agreement": {
    zh: "了解注销 {{brand}} 账号的条件、后果与注意事项。",
    en: "Learn about the conditions, consequences, and precautions for deleting your Raytone account.",
  },
};

const DEFAULT_DOC_SLUG = DOC_SLUG_BY_ID[DEFAULT_DOC_ID];
function docPathForId(id: string) {
  return `/docs/${DOC_SLUG_BY_ID[id] ?? DEFAULT_DOC_SLUG}`;
}

function getDocItem(id: string) {
  return SIDEBAR_ITEMS.find((item) => item.id === id);
}

// 产品简介/API 参考/工具集成等 guide 文档里硬编码的是国际网关地址，作为待替换 key；
// 展示给用户的实际网关由 getPublicGatewayBaseUrl() 给出（admin /auth/config 下发 →
// 构建期 VITE_GATEWAY_BASE_URL → 默认 https://api.raytone.ai），与 API Keys 页面一致。
// 后续域名调整由 configmap/env 驱动，前端无需改代码。
const DOC_GATEWAY_BASE_URL_PLACEHOLDER = "https://api.raytone.ai";

function rewriteApiBaseUrl(html: string): string {
  const gatewayBaseUrl = getPublicGatewayBaseUrl();
  const apiBaseUrl = getPublicApiBaseUrl();
  return html
    .split("https://api.iruidong.com/v1")
    .join(apiBaseUrl)
    .split("https://api.iruidong.com")
    .join(gatewayBaseUrl)
    .split(`${DOC_GATEWAY_BASE_URL_PLACEHOLDER}/v1`)
    .join(apiBaseUrl)
    .split(DOC_GATEWAY_BASE_URL_PLACEHOLDER)
    .join(gatewayBaseUrl);
}

function sourceHtmlForDoc(lang: Lang, activeDocId: string, provider: AuthProvider) {
  // 法务文档严格按登录身份源区分（与 UI 语言解耦）：
  //   logto = 国内版（cn，未提供则回退国际中文 zh）；auth0 = 国际版（en）。
  if (Object.prototype.hasOwnProperty.call(LEGAL_SOURCE_MARKDOWN, activeDocId)) {
    if (isDomesticDeployment()) {
      return LEGAL_SECTION_HTML_CN[activeDocId] ?? LEGAL_SECTION_HTML_BY_LANG.zh[activeDocId] ?? "";
    }
    return LEGAL_SECTION_HTML_BY_LANG.en[activeDocId] ?? "";
  }
  if (isDomesticDeployment() && PLATFORM_DOC_MARKDOWN_BY_ID[activeDocId]) {
    const markdown = applyBrand(PLATFORM_DOC_MARKDOWN_BY_ID[activeDocId]);
    return rewriteApiBaseUrl(renderContentMarkdown(markdown, "zh"));
  }
  // 国内版 guide：若该 docId 提供了 cn override（如 FAQ），优先用 cn 内容（与 UI 语言解耦）。
  const raw = isDomesticDeployment() && GUIDE_SECTION_HTML_CN[activeDocId]
    ? GUIDE_SECTION_HTML_CN[activeDocId]
    : GUIDE_SECTION_HTML_BY_LANG[lang][activeDocId] ?? "";
  return rewriteDocCurrencyPlaceholders(rewriteApiBaseUrl(raw));
}

function withGeneratedHeadingIds(html: string, activeDocId: string, activeDocTitle: string) {
  const tocItems: TocItem[] = [];
  const nextHtml = html.replace(/<h([23])([^>]*)>([\s\S]*?)<\/h\1>/g, (match, level: string, attrs: string, content: string) => {
    const id = `${activeDocId}-heading-${tocItems.length + 1}`;
    const depth: 2 | 3 = level === "3" ? 3 : 2;
    tocItems.push({
      id,
      label: textFromHtml(content) || activeDocTitle,
      depth,
    });
    const attrsWithoutId = attrs.replace(/\s+id=(["']).*?\1/g, "");
    return `<h${level}${attrsWithoutId} id="${id}">${content}</h${level}>`;
  });

  return {
    html: nextHtml,
    tocItems: tocItems.length ? tocItems : [{ id: activeDocId, label: activeDocTitle, depth: 2 as const }],
  };
}

function prepareDocContent(lang: Lang, activeDocId: string, activeDocTitle: string, provider: AuthProvider): PreparedDocContent {
  const rawHtml = sourceHtmlForDoc(lang, activeDocId, provider);
  const isLegalDoc = Object.prototype.hasOwnProperty.call(LEGAL_SOURCE_MARKDOWN, activeDocId);
  const isApiReferenceDoc = activeDocId === "api-reference";
  const isPlatformDoc = isDomesticDeployment() && Boolean(PLATFORM_DOC_MARKDOWN_BY_ID[activeDocId]);
  const fallbackHtml = lang === "en"
    ? "<p>This document section is not available yet.</p>"
    : "<p>该文档章节暂未提供内容。</p>";
  const prepared = withGeneratedHeadingIds(
    rawHtml || fallbackHtml,
    activeDocId,
    activeDocTitle,
  );

  return {
    ...prepared,
    isLegalDoc,
    isApiReferenceDoc,
    isPlatformDoc,
  };
}

export default function DocsPage() {
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const { slug } = useParams<{ slug?: string }>();
  const lang: Lang = (i18n.resolvedLanguage || i18n.language || "zh").startsWith("en") ? "en" : "zh";
  // 法务文档内容按部署区域展示；未配置区域时由 provider 兜底推断国内/国际版。
  const provider: AuthProvider = getAuthConfig().provider;
  const isDomestic = isDomesticDeployment();
  const contentProvider: AuthProvider = isDomestic ? "logto" : provider;
  // 侧栏按 provider 过滤：国内独有/国际独有条目各自只在对应部署展示。
  const visibleGroups = useMemo(
    () =>
      SIDEBAR_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (item.domesticOnly && !isDomestic) return false;
          if (item.overseasOnly && isDomestic) return false;
          return true;
        }),
      })).filter((group) => group.items.length > 0),
    [isDomestic],
  );
  const visibleItems = useMemo(
    () => visibleGroups.flatMap((group) => group.items),
    [visibleGroups],
  );
  const ui = UI_TEXT[lang];
  const slugDocId = slug ? DOC_ID_BY_SLUG[slug] : DEFAULT_DOC_ID;
  const activeDocId = slugDocId ?? DEFAULT_DOC_ID;
  const activeDocItem = getDocItem(activeDocId);
  const activeDocTitle = activeDocItem?.label[lang] ?? ui.title;
  const activeDocSubtitle = applyBrand(DOC_PAGE_SUBTITLES[activeDocId]?.[lang] || ui.subtitle);
  const activeDocIndex = visibleItems.findIndex((item) => item.id === activeDocId);
  const previousDoc = activeDocIndex > 0 ? visibleItems[activeDocIndex - 1] : undefined;
  const nextDoc = activeDocIndex >= 0 && activeDocIndex < visibleItems.length - 1
    ? visibleItems[activeDocIndex + 1]
    : undefined;
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({
    "quick-start": true,
    "account-billing": true,
    stability: true,
    "api-manual": true,
    integrations: true,
    help: true,
    legal: true,
  });
  const preparedDoc = useMemo(
    () => prepareDocContent(lang, activeDocId, activeDocTitle, contentProvider),
    [activeDocId, activeDocTitle, contentProvider, lang],
  );
  const tocItems = preparedDoc.tocItems;
  const [activeToc, setActiveToc] = useState(activeDocId);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  function scrollToAnchor(id: string) {
    const scroller = scrollerRef.current;
    const target = scroller?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!scroller || !target) return;
    const offset =
      target.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    scroller.scrollTo({ top: offset - 16, behavior: "smooth" });
  }

  function handleDocSelect(id: string) {
    navigate(docPathForId(id));
  }

  function handleTocJump(id: string) {
    setActiveToc(id);
    scrollToAnchor(id);
  }

  useEffect(() => {
    const activeGroup = SIDEBAR_GROUPS.find((group) => group.items.some((item) => item.id === activeDocId));
    if (!activeGroup) return;
    setGroupOpen((current) => {
      if (current[activeGroup.id] !== false) return current;
      return { ...current, [activeGroup.id]: true };
    });
  }, [activeDocId]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTo({ top: 0 });
    setActiveToc(tocItems[0]?.id ?? activeDocId);
  }, [activeDocId, tocItems]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || tocItems.length === 0) return;
    const scrollContainer = scroller;

    function updateActiveToc() {
      const maxScrollTop = scrollContainer.scrollHeight - scrollContainer.clientHeight;
      let current = tocItems[0]?.id;
      if (scrollContainer.scrollTop >= maxScrollTop - 2) {
        current = tocItems[tocItems.length - 1]?.id;
      }
      const activationOffset = Math.min(320, scrollContainer.clientHeight * 0.35);
      if (scrollContainer.scrollTop < maxScrollTop - 2) {
        for (const item of tocItems) {
          const target = scrollContainer.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`);
          if (!target) continue;
          if (target.offsetTop - scrollContainer.scrollTop <= activationOffset) {
            current = item.id;
          }
        }
      }
      if (current) {
        setActiveToc(current);
      }
    }

    updateActiveToc();
    scrollContainer.addEventListener("scroll", updateActiveToc, { passive: true });
    return () => scrollContainer.removeEventListener("scroll", updateActiveToc);
  }, [tocItems]);

  if (slug && !slugDocId) {
    return <Navigate to={`/docs/${DEFAULT_DOC_SLUG}`} replace />;
  }

  // 国内独有文档（如充值协议）在国际版（auth0）下不可达：直接访问 URL 也重定向回默认文档，
  // 与“国际版不展示”保持一致（仅过滤侧栏不够，slug 仍会解析成 active doc）。
  if (activeDocItem?.domesticOnly && !isDomestic) {
    return <Navigate to={`/docs/${DEFAULT_DOC_SLUG}`} replace />;
  }

  // 国际版独有文档（如额度说明）在国内版（logto）下不可达：直接访问 URL
  // 也重定向回默认文档，避免侧栏隐藏后仍能通过 slug 打开。
  if (activeDocItem?.overseasOnly && isDomestic) {
    return <Navigate to={`/docs/${DEFAULT_DOC_SLUG}`} replace />;
  }

  return (
    <div className="api-doc-root">
      <div className="api-doc-shell">
        <aside className="api-doc-sidebar">
          {visibleGroups.map((group) => {
            const isOpen = groupOpen[group.id] !== false;
            return (
              <div key={group.id} className={`api-doc-filter ${isOpen ? "is-open" : ""}`}>
                <button
                  type="button"
                  className="api-doc-filter-trigger"
                  onClick={() => setGroupOpen((current) => ({ ...current, [group.id]: !isOpen }))}
                  aria-expanded={isOpen}
                >
                  <span className="api-doc-filter-label">
                    <group.Icon size={14} strokeWidth={1.8} />
                    <span>{group.label[lang]}</span>
                  </span>
                  <ChevronDown size={14} strokeWidth={1.8} className="api-doc-filter-chevron" />
                </button>
                <div className="api-doc-filter-body">
                  <div>
                    <ul className="api-doc-filter-list">
                      {group.items.map((item) => {
                        const isActive = activeDocId === item.id;
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              className={`api-doc-item ${isActive ? "is-active" : ""}`}
                              onClick={() => handleDocSelect(item.id)}
                            >
                              <item.Icon size={14} strokeWidth={1.8} />
                              <span className="api-doc-item-label">{item.label[lang]}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </div>
            );
          })}
        </aside>

        <span className="api-doc-divider" aria-hidden />

        <main className="api-doc-main">
          <div className="api-doc-main-header">
            <header className="api-doc-main-head">
              <div className="api-doc-main-title-wrap">
                <h1 className="api-doc-main-title">{activeDocTitle}</h1>
              </div>
            </header>
            <label className="api-doc-mobile-picker">
              <span>{ui.pagePicker}</span>
              <select value={activeDocId} onChange={(event) => handleDocSelect(event.target.value)}>
                {visibleGroups.map((group) => (
                  <optgroup key={group.id} label={group.label[lang]}>
                    {group.items.map((item) => (
                      <option key={item.id} value={item.id}>{item.label[lang]}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          </div>

          <div className="api-doc-scroller" ref={scrollerRef}>
            {preparedDoc.isPlatformDoc ? (
              <p className="api-doc-updated-at">{ui.updatedAt}</p>
            ) : (
              <>
                <div className="api-doc-breadcrumb">{ui.breadcrumb}</div>
                <p className="api-doc-subtitle">{activeDocSubtitle}</p>
              </>
            )}

            <div className="api-doc-body">
              <DocsContent activeDocId={activeDocId} preparedDoc={preparedDoc} />
            </div>

            <nav className="api-doc-page-nav" aria-label={ui.pageNavigation}>
              {previousDoc ? (
                <button
                  type="button"
                  className="api-doc-page-link is-previous"
                  onClick={() => handleDocSelect(previousDoc.id)}
                  aria-label={`${ui.previousPage}：${previousDoc.label[lang]}`}
                >
                  <ArrowLeft size={18} strokeWidth={1.8} aria-hidden />
                  <span className="api-doc-page-link-copy">
                    <span className="api-doc-page-link-direction">{ui.previousPage}</span>
                    <span className="api-doc-page-link-title">{previousDoc.label[lang]}</span>
                  </span>
                </button>
              ) : null}
              {nextDoc ? (
                <button
                  type="button"
                  className="api-doc-page-link is-next"
                  onClick={() => handleDocSelect(nextDoc.id)}
                  aria-label={`${ui.nextPage}：${nextDoc.label[lang]}`}
                >
                  <span className="api-doc-page-link-copy">
                    <span className="api-doc-page-link-direction">{ui.nextPage}</span>
                    <span className="api-doc-page-link-title">{nextDoc.label[lang]}</span>
                  </span>
                  <ArrowRight size={18} strokeWidth={1.8} aria-hidden />
                </button>
              ) : null}
            </nav>
          </div>
        </main>

        <aside className="api-doc-toc">
          <div className="api-doc-toc-label">{ui.onThisPage}</div>
          <ul className="api-doc-toc-list">
            {tocItems.map((item) => {
              const active = activeToc === item.id;
              return (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    className={`api-doc-toc-link ${item.depth === 3 ? "is-nested" : ""} ${active ? "is-active" : ""}`}
                    onClick={(event) => {
                      event.preventDefault();
                      handleTocJump(item.id);
                    }}
                  >
                    {item.label}
                  </a>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}

function handleGuideContentClick(event: MouseEvent<HTMLElement>) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (!target) return;

  const copyButton = target.closest<HTMLButtonElement>(".copy-btn");
  if (copyButton) {
    event.preventDefault();
    const code = copyButton.closest(".code-wrap, .standalone-code")?.querySelector<HTMLElement>("code");
    const text = code?.innerText ?? "";
    if (text) {
      navigator.clipboard?.writeText(text).catch(() => undefined);
    }
    const originalLabel = copyButton.textContent || "Copy";
    copyButton.textContent = originalLabel.includes("复制") ? "已复制" : "Copied";
    window.setTimeout(() => {
      copyButton.textContent = originalLabel;
    }, 1200);
    return;
  }

  const tabButton = target.closest<HTMLButtonElement>(".tab-btn");
  if (tabButton) {
    event.preventDefault();
    const tabGroup = tabButton.closest<HTMLElement>(".tab-group");
    if (!tabGroup) return;
    const buttons = Array.from(tabGroup.querySelectorAll<HTMLButtonElement>(".tab-btn"));
    const panes = Array.from(tabGroup.querySelectorAll<HTMLElement>(".tab-pane"));
    const activeIndex = buttons.indexOf(tabButton);
    buttons.forEach((button, index) => button.classList.toggle("active", index === activeIndex));
    panes.forEach((pane, index) => pane.classList.toggle("active", index === activeIndex));
    return;
  }

  const childToggle = target.closest<HTMLButtonElement>(".child-toggle");
  if (childToggle) {
    event.preventDefault();
    childToggle.classList.toggle("open");
    childToggle.nextElementSibling?.classList.toggle("open");
    return;
  }

  const hashLink = target.closest<HTMLAnchorElement>('a[href^="#"]');
  if (hashLink) {
    const hash = hashLink.getAttribute("href");
    const id = hash?.slice(1);
    const root = hashLink.closest<HTMLElement>(".api-doc-article-section");
    const anchorTarget = id ? root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null;
    if (anchorTarget) {
      event.preventDefault();
      const scroller = hashLink.closest<HTMLElement>(".api-doc-scroller");
      if (scroller) {
        const offset =
          anchorTarget.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop;
        scroller.scrollTo({ top: offset - 16, behavior: "smooth" });
      } else {
        anchorTarget.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
    return;
  }

  const faqQuestion = target.closest<HTMLElement>(".faq-q");
  if (faqQuestion) {
    event.preventDefault();
    faqQuestion.closest<HTMLElement>(".faq-item")?.classList.toggle("open");
  }
}

function DocsContent({
  activeDocId,
  preparedDoc,
}: {
  activeDocId: string;
  preparedDoc: PreparedDocContent;
}) {
  return (
    <section
      id={activeDocId}
      className={`api-doc-article-section api-doc-html-content ${preparedDoc.isLegalDoc ? "is-legal-doc" : ""} ${preparedDoc.isApiReferenceDoc ? "api-reference-content" : ""} ${preparedDoc.isPlatformDoc ? "is-platform-doc" : ""}`}
      onClick={handleGuideContentClick}
      dangerouslySetInnerHTML={{ __html: preparedDoc.html }}
    />
  );
}
