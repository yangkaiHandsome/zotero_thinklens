import type { SyncPayload, SyncPayloadAnnotation, SyncPayloadPage } from "../types";

export type SyncNoteKind = "knowledge" | "annotations";

export interface DetectedNoteAnchor {
  kind: SyncNoteKind;
  projectId: string;
  version?: string;
}

const ALLOWED_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "div",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "sub",
  "sup",
  "mark",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "a",
]);

const VOID_TAGS = new Set(["br", "hr"]);

const HEADING_DEMOTE: Record<string, string> = {
  h1: "h3",
  h2: "h3",
  h3: "h4",
  h4: "h4",
  h5: "h5",
  h6: "h6",
};

export function escapeHtml(text: string): string {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeHref(rawHref: string): boolean {
  const cleaned = rawHref.trim().toLowerCase();
  return (
    cleaned.startsWith("https://") ||
    cleaned.startsWith("http://") ||
    cleaned.startsWith("mailto:")
  );
}

function sanitizeAttributes(tag: string, rawAttrs: string): string {
  if (!rawAttrs || !rawAttrs.trim()) return "";
  const kept: string[] = [];
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";

    // Never allow inline event handlers or style/class injection
    if (name.startsWith("on")) continue;

    if (tag === "a" && name === "href") {
      if (isSafeHref(value)) {
        kept.push(`href="${escapeHtml(value.trim())}"`);
      }
      continue;
    }
    if ((tag === "td" || tag === "th") && (name === "colspan" || name === "rowspan")) {
      const num = parseInt(value, 10);
      if (Number.isInteger(num) && num > 1 && num <= 20) {
        kept.push(`${name}="${num}"`);
      }
      continue;
    }
  }

  return kept.length > 0 ? " " + kept.join(" ") : "";
}

/**
 * Converts ThinkLens rich knowledge card HTML into clean, ProseMirror-safe semantic HTML
 * suitable for Zotero child notes. Strips scripts, styles, iframes, SVGs, event handlers,
 * unsafe URIs, and complex CSS classes.
 */
export function sanitizeHtmlForZoteroNote(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return "";

  let html = String(rawHtml);

  // 1. Strip dangerous / unsupported blocks completely (including their inner content)
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  html = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  html = html.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "");
  html = html.replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "");
  html = html.replace(/<embed\b[^>]*\/?>/gi, "");
  html = html.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "<p><em>[交互图表请在 ThinkLens 中查看]</em></p>");

  // 2. Filter all remaining tags against strict allowlist
  html = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g, (full, rawTag: string, rawAttrs: string) => {
    const isClosing = full.startsWith("</");
    const lowerTag = rawTag.toLowerCase();

    if (!ALLOWED_TAGS.has(lowerTag)) {
      // Unwrap unknown/block structural tags like section/article/header/footer cleanly
      if (["section", "article", "header", "footer", "main", "aside", "figure", "figcaption"].includes(lowerTag)) {
        return isClosing ? "</p>" : "<p>";
      }
      return "";
    }

    const mappedTag = HEADING_DEMOTE[lowerTag] || lowerTag;

    if (isClosing) {
      return VOID_TAGS.has(mappedTag) ? "" : `</${mappedTag}>`;
    }
    if (VOID_TAGS.has(mappedTag)) {
      return `<${mappedTag}/>`;
    }

    const safeAttrs = sanitizeAttributes(mappedTag, rawAttrs);
    return `<${mappedTag}${safeAttrs}>`;
  });

  // 3. Clean up empty wrapper paragraphs and collapse excess whitespace
  html = html
    .replace(/<p>\s*<\/p>/gi, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return html;
}

function formatSyncTimestamp(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return new Date().toISOString().slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildAnchorUrl(baseUrl: string, kind: SyncNoteKind): string {
  try {
    const u = new URL(baseUrl);
    u.hash = `thinklens-sync=${kind}`;
    return u.toString();
  } catch {
    return `${baseUrl}#thinklens-sync=${kind}`;
  }
}

export function renderKnowledgeCardsNoteHtml(
  payload: SyncPayload,
  syncedAtIso?: string,
): string {
  const title = escapeHtml(payload.project.name || "未命名论文");
  const syncTime = escapeHtml(formatSyncTimestamp(syncedAtIso));
  const workspaceHref = escapeHtml(payload.project.workspace_url);
  const readerHref = escapeHtml(payload.project.reader_url);
  const anchorHref = escapeHtml(buildAnchorUrl(payload.project.workspace_url, "knowledge"));
  const pages: SyncPayloadPage[] = payload.pages || [];

  const parts: string[] = [
    `<h1>[ThinkLens 知识卡片] ${title}</h1>`,
    `<p>同步时间：${syncTime} · 共 ${pages.length} 张卡片 · <a href="${workspaceHref}">在 ThinkLens 中继续对话</a> · <a href="${readerHref}">打开双语阅读</a></p>`,
    `<p><em>此笔记由 ThinkLens 自动同步。如需记录个人思考建议另建子笔记；若直接修改本笔记，下次同步前会提醒您确认。</em></p>`,
    "<hr/>",
  ];

  if (pages.length === 0) {
    parts.push("<p>当前论文在 ThinkLens 中暂无知识卡片。点击上方「在 ThinkLens 中继续对话」生成后可再次拉取。</p>");
  } else {
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const num = page.index || i + 1;
      const cardTitle = escapeHtml(page.title || `知识卡片 ${num}`);
      const cleanBody = sanitizeHtmlForZoteroNote(page.html || "");
      parts.push(`<h2>${num}. ${cardTitle}</h2>`);
      parts.push(cleanBody || "<p><em>（空白卡片）</em></p>");
      if (i < pages.length - 1) {
        parts.push("<hr/>");
      }
    }
  }

  parts.push(
    `<p data-thinklens-sync="knowledge" data-project-id="${escapeHtml(payload.project.id)}" data-sync-version="${escapeHtml(payload.knowledge_version)}"><a href="${anchorHref}">ThinkLens 知识卡片同步源</a></p>`,
  );

  return parts.join("\n");
}

export function renderAnnotationsNoteHtml(
  payload: SyncPayload,
  syncedAtIso?: string,
): string {
  const title = escapeHtml(payload.project.name || "未命名论文");
  const syncTime = escapeHtml(formatSyncTimestamp(syncedAtIso));
  const readerHref = escapeHtml(payload.project.reader_url);
  const anchorHref = escapeHtml(buildAnchorUrl(payload.project.reader_url, "annotations"));
  const annotations: SyncPayloadAnnotation[] = payload.annotations || [];

  const parts: string[] = [
    `<h1>[ThinkLens 阅读批注] ${title}</h1>`,
    `<p>同步时间：${syncTime} · 共 ${annotations.length} 条批注 · <a href="${readerHref}">在 ThinkLens 中双语阅读</a></p>`,
    `<p><em>此笔记由 ThinkLens 自动同步。若直接修改本笔记，下次同步前会提醒您确认。</em></p>`,
    "<hr/>",
  ];

  if (annotations.length === 0) {
    parts.push("<p>当前论文在 ThinkLens 中暂无阅读划线或批注。</p>");
  } else {
    const byPage = new Map<number, SyncPayloadAnnotation[]>();
    for (const ann of annotations) {
      const pageNum = Number(ann.page_number) || 1;
      const list = byPage.get(pageNum);
      if (list) list.push(ann);
      else byPage.set(pageNum, [ann]);
    }

    const sortedPages = Array.from(byPage.keys()).sort((a, b) => a - b);
    for (const pageNum of sortedPages) {
      parts.push(`<h2>第 ${pageNum} 页</h2>`);
      const items = byPage.get(pageNum) || [];
      for (const ann of items) {
        const targetLabel = ann.target === "translation" ? "[译文]" : "[原文]";
        const typeLabel =
          ann.type === "underline" ? "下划线" : ann.type === "note" ? "笔记" : "高亮";
        const tagsHtml =
          ann.tags && ann.tags.length > 0
            ? ` · ${ann.tags.map((t) => `<code>#${escapeHtml(t)}</code>`).join(" ")}`
            : "";

        if (ann.text && ann.text.trim()) {
          parts.push(
            `<blockquote><p><strong>${targetLabel} ${typeLabel}</strong>${tagsHtml}</p><p>${escapeHtml(ann.text.trim())}</p></blockquote>`,
          );
        } else {
          parts.push(`<p><strong>${targetLabel} ${typeLabel}</strong>${tagsHtml}</p>`);
        }

        if (ann.note && ann.note.trim()) {
          const noteLines = escapeHtml(ann.note.trim()).replace(/\n/g, "<br/>");
          parts.push(`<p><strong>批注：</strong>${noteLines}</p>`);
        }
      }
    }
  }

  parts.push(
    `<p data-thinklens-sync="annotations" data-project-id="${escapeHtml(payload.project.id)}" data-sync-version="${escapeHtml(payload.annotations_version)}"><a href="${anchorHref}">ThinkLens 阅读批注同步源</a></p>`,
  );

  return parts.join("\n");
}

/**
 * Identifies a ThinkLens synced note using either `data-thinklens-sync` attributes
 * OR the ProseMirror-resilient `#thinklens-sync=...` deep link anchor.
 */
export function detectThinkLensNoteAnchor(noteHtml: string): DetectedNoteAnchor | null {
  if (!noteHtml) return null;

  // 1. Primary: data-thinklens-sync attributes
  const dataSyncMatch = noteHtml.match(
    /data-thinklens-sync=["'](knowledge|annotations)["'][^>]*data-project-id=["']([^"']+)["'](?:[^>]*data-sync-version=["']([^"']+)["'])?/i,
  );
  if (dataSyncMatch) {
    return {
      kind: dataSyncMatch[1].toLowerCase() as SyncNoteKind,
      projectId: dataSyncMatch[2],
      version: dataSyncMatch[3],
    };
  }

  // 2. Fallback: ProseMirror-safe href link anchor (/workspace/{id}#thinklens-sync=knowledge or /reader/{id}#thinklens-sync=annotations)
  const linkMatch = noteHtml.match(
    /href=["']https?:\/\/[^"']+\/(?:workspace|reader)\/([A-Za-z0-9_-]+)(?:\?[^"']*)?#thinklens-sync=(knowledge|annotations)["']/i,
  );
  if (linkMatch) {
    return {
      kind: linkMatch[2].toLowerCase() as SyncNoteKind,
      projectId: linkMatch[1],
    };
  }

  return null;
}

/**
 * Normalizes ProseMirror-serialized HTML before hashing so benign formatting differences
 * do not trigger false user-edit conflict warnings.
 */
export function normalizeNoteHtmlForDiff(html: string): string {
  return String(html || "")
    .replace(/\r\n/g, "\n")
    .replace(/>\s+</g, "><")
    .replace(/\s+/g, " ")
    .trim();
}
