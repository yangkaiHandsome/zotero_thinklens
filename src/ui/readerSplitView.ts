import { authService } from "../auth/authService";
import { config, PLUGIN_VERSION } from "../config";
import { getActiveReaderCurrentPage } from "../sync/localPdfPageExtractor";
import { sanitizeHtmlForZoteroNote } from "../sync/noteHtmlConverter";
import { sendItemsToThinkLens, type SendHooks } from "../sync/sendToThinkLens";
import {
  getCachedTranslationForPage,
  translateReaderPageStateless,
} from "../sync/translateService";
import type { CachedPageTranslation, TranslationStyle, TranslationViewMode } from "../types";
import { createAbortController } from "../utils/abort";
import { CancelledError } from "../utils/errors";
import { logger } from "../utils/logger";
import { getZoteroVersion, openExternalUrl } from "../utils/zoteroCompat";
import {
  createTranslationProgressView,
  type TranslationProgressViewHandle,
} from "./translationProgress";

const STYLE_ID = "thinklens-split-view-style";
const TOPBAR_CLASS = "thinklens-split-topbar";
const PANE_CLASS = "thinklens-split-pane";
const SPLITTER_CLASS = "thinklens-split-resizer";
// 暂时关闭“翻页自动译”以控制 token 消耗；以后需要恢复时改为 true 即可
export const AUTO_TRANSLATE_ON_FLIP_ENABLED = false;

const STYLE_OPTIONS: Array<{ value: TranslationStyle; label: string }> = [
  { value: "academic", label: "学术规范" },
  { value: "readable", label: "通俗易懂" },
  { value: "literal", label: "忠实直译" },
];

const LANG_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

export interface PageRectMetrics {
  pageNumber: number;
  top: number;
  height: number;
}

export type ScrollAnchor =
  | { kind: "before-first"; pageNumber: number; fraction: number }
  | { kind: "page"; pageNumber: number; fraction: number }
  | { kind: "gap"; pageNumber: number; nextPageNumber: number; fraction: number }
  | { kind: "after-last"; pageNumber: number; fraction: number };

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function computeScrollAnchor(
  scrollTop: number,
  pages: PageRectMetrics[],
): ScrollAnchor | null {
  if (pages.length === 0) return null;
  const first = pages[0];
  if (scrollTop < first.top) {
    return {
      kind: "before-first",
      pageNumber: first.pageNumber,
      fraction: first.top > 0 ? clamp(scrollTop / first.top, 0, 1) : 0,
    };
  }

  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    const pBottom = p.top + p.height;
    if (scrollTop <= pBottom) {
      return {
        kind: "page",
        pageNumber: p.pageNumber,
        fraction: p.height > 0 ? clamp((scrollTop - p.top) / p.height, 0, 1) : 0,
      };
    }
    const next = pages[i + 1];
    if (next && scrollTop < next.top) {
      const gap = next.top - pBottom;
      return {
        kind: "gap",
        pageNumber: p.pageNumber,
        nextPageNumber: next.pageNumber,
        fraction: gap > 0 ? clamp((scrollTop - pBottom) / gap, 0, 1) : 0,
      };
    }
  }

  const last = pages[pages.length - 1];
  return {
    kind: "after-last",
    pageNumber: last.pageNumber,
    fraction: 1,
  };
}

export function computeTargetScrollTop(
  anchor: ScrollAnchor,
  targetPages: PageRectMetrics[],
  targetMaxScroll: number,
  sourceAtBottom = false,
): number {
  const maxScroll = Math.max(0, targetMaxScroll);
  if (targetPages.length === 0 || maxScroll <= 0) return 0;
  if (sourceAtBottom || anchor.kind === "after-last") return Math.round(maxScroll);

  if (anchor.kind === "before-first") {
    const first = targetPages[0];
    return Math.round(clamp(first.top * anchor.fraction, 0, maxScroll));
  }

  if (anchor.kind === "page") {
    const target = targetPages.find((p) => p.pageNumber === anchor.pageNumber);
    if (!target) return 0;
    return Math.round(clamp(target.top + anchor.fraction * target.height, 0, maxScroll));
  }

  const prev = targetPages.find((p) => p.pageNumber === anchor.pageNumber);
  const next = targetPages.find((p) => p.pageNumber === anchor.nextPageNumber);
  if (!prev) return 0;
  const prevBottom = prev.top + prev.height;
  if (!next) return Math.round(clamp(prevBottom, 0, maxScroll));
  const gap = Math.max(0, next.top - prevBottom);
  return Math.round(clamp(prevBottom + anchor.fraction * gap, 0, maxScroll));
}

export function pickDominantPage(
  scrollTop: number,
  viewportHeight: number,
  pages: PageRectMetrics[],
): number | null {
  if (pages.length === 0) return null;
  const viewBottom = scrollTop + Math.max(1, viewportHeight);
  const viewMid = scrollTop + Math.max(1, viewportHeight) / 2;

  let bestPage = pages[0].pageNumber;
  let bestOverlap = -1;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const p of pages) {
    const pBottom = p.top + p.height;
    const overlap = Math.max(0, Math.min(viewBottom, pBottom) - Math.max(scrollTop, p.top));
    const mid = p.top + p.height / 2;
    const dist = Math.abs(mid - viewMid);
    if (overlap > bestOverlap + 1 || (Math.abs(overlap - bestOverlap) <= 1 && dist < bestDist)) {
      bestOverlap = overlap;
      bestDist = dist;
      bestPage = p.pageNumber;
    }
  }
  return bestPage;
}

function getReaderUiWindow(reader: any): Window | null {
  return reader?._iframeWindow ?? null;
}

function getInternalReader(reader: any): any {
  return reader?._internalReader ?? reader?._iframeWindow?.reader ?? null;
}

function getPdfViewerWindow(reader: any): any {
  return (
    reader?._internalReader?._primaryView?._iframeWindow ??
    reader?._iframeWindow?.reader?._primaryView?._iframeWindow ??
    null
  );
}

function getPdfTotalPages(reader: any): number | null {
  try {
    const count = getPdfViewerWindow(reader)?.PDFViewerApplication?.pagesCount;
    return typeof count === "number" && count > 0 ? count : null;
  } catch {
    return null;
  }
}

function getReaderKey(reader: any): string {
  return String(reader?._instanceID || reader?.tabID || reader?.itemID || "default");
}

function ensureSplitStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .${SPLITTER_CLASS} {
      flex: 0 0 6px;
      width: 6px;
      cursor: col-resize;
      background: transparent;
      border-left: 1px solid rgba(128, 128, 128, 0.24);
      position: relative;
      z-index: 25;
      transition: background-color 0.15s ease;
      user-select: none;
    }
    .${SPLITTER_CLASS}:hover,
    .${SPLITTER_CLASS}[data-dragging="true"] {
      background: rgba(10, 133, 163, 0.25);
      border-left-color: #0a85a3;
    }
    .${PANE_CLASS} {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-width: 260px;
      box-sizing: border-box;
      background: var(--material-background, #f6f7f9);
      color: var(--fill-primary, #1f2937);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 12px;
      overflow: hidden;
      position: relative;
      z-index: 20;
    }
    .${TOPBAR_CLASS} {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 10px;
      min-height: 36px;
      box-sizing: border-box;
      border-bottom: 1px solid rgba(128, 128, 128, 0.22);
      background: var(--material-toolbar, #ffffff);
      color: var(--fill-primary, #1f2937);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 12px;
      flex-shrink: 0;
      z-index: 28;
    }
    .${TOPBAR_CLASS}[data-shared="true"] {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
    }
    @media (prefers-color-scheme: dark) {
      .${PANE_CLASS} {
        background: var(--material-background, #1e1e1e);
        color: var(--fill-primary, #e5e7eb);
      }
      .${TOPBAR_CLASS} {
        background: var(--material-toolbar, #252526);
        color: var(--fill-primary, #e5e7eb);
        border-bottom-color: rgba(255, 255, 255, 0.12);
      }
      .${PANE_CLASS} .tl-page-card {
        background: #252526;
        box-shadow: 0 2px 12px rgba(0, 0, 0, 0.4);
      }
    }
    .${TOPBAR_CLASS} .tl-header-group,
    .${PANE_CLASS} .tl-header-group {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .${TOPBAR_CLASS} .tl-select {
      padding: 3px 6px;
      border-radius: 5px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: transparent;
      color: inherit;
      font-size: 11.5px;
      cursor: pointer;
    }
    .${TOPBAR_CLASS} .tl-btn,
    .${PANE_CLASS} .tl-btn {
      padding: 4px 9px;
      border-radius: 5px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: transparent;
      color: inherit;
      font-size: 11.5px;
      cursor: pointer;
      white-space: nowrap;
    }
    .${TOPBAR_CLASS} .tl-btn:disabled,
    .${PANE_CLASS} .tl-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .${TOPBAR_CLASS} .tl-btn-primary,
    .${PANE_CLASS} .tl-btn-primary {
      background: #0a85a3;
      border-color: #0a85a3;
      color: #ffffff;
      font-weight: 500;
    }
    .${TOPBAR_CLASS} .tl-btn-ghost,
    .${PANE_CLASS} .tl-btn-ghost {
      border-color: transparent;
      padding: 4px 6px;
    }
    .${TOPBAR_CLASS} .tl-btn-ghost:hover,
    .${PANE_CLASS} .tl-btn-ghost:hover {
      background: rgba(128, 128, 128, 0.14);
    }
    .${TOPBAR_CLASS} .tl-page-pill {
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(10, 133, 163, 0.13);
      color: #0a85a3;
      font-size: 11.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .${TOPBAR_CLASS} .tl-toggle {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11.5px;
      cursor: pointer;
      user-select: none;
      opacity: 0.88;
      white-space: nowrap;
    }
    .${TOPBAR_CLASS} .tl-status-inline {
      font-size: 11px;
      opacity: 0.72;
      max-width: 268px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding-left: 2px;
    }
    .${PANE_CLASS} .tl-viewport {
      flex: 1 1 0%;
      overflow: auto;
      position: relative;
      padding: 0;
      box-sizing: border-box;
    }
    .${PANE_CLASS} .tl-stage {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 9px;
      padding: 9px 8px 24px;
      min-height: 100%;
      box-sizing: border-box;
    }
    .${PANE_CLASS} .tl-page-slot {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      flex-shrink: 0;
      width: 100%;
      max-width: 100%;
      box-sizing: border-box;
    }
    .${PANE_CLASS} .tl-page-slot[data-exact-scale="true"] {
      max-width: none;
    }
    .${PANE_CLASS} .tl-page-card {
      background: #ffffff;
      border-radius: 4px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
      overflow: hidden;
      width: 100%;
      max-width: 100%;
      box-sizing: border-box;
    }
    .${PANE_CLASS} .tl-page-card[data-exact-scale="true"] {
      max-width: none;
    }
    .${PANE_CLASS} .tl-layout-img {
      display: block;
      width: 100%;
      height: auto;
    }
    .${PANE_CLASS} .tl-text-wrap {
      width: 100%;
      max-width: 720px;
      padding: 18px 22px;
      font-size: 14px;
      line-height: 1.78;
      word-break: break-word;
      box-sizing: border-box;
      background: var(--material-background, #ffffff);
      border-radius: 8px;
      border: 1px solid rgba(128, 128, 128, 0.18);
    }
    .${PANE_CLASS} .tl-slot-placeholder {
      width: 100%;
      height: 100%;
      min-height: 280px;
      padding: 20px;
      box-sizing: border-box;
      border-radius: 4px;
      background: #ffffff;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.08);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    @media (prefers-color-scheme: dark) {
      .${PANE_CLASS} .tl-slot-placeholder {
        background: #252526;
        box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
      }
    }
    .${PANE_CLASS} .tl-empty-card {
      margin: auto;
      max-width: 360px;
      text-align: center;
      padding: 24px 20px;
      border-radius: 10px;
      border: 1px dashed rgba(128, 128, 128, 0.35);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
    }
    .${PANE_CLASS} .tl-empty-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }
    .${PANE_CLASS} .tl-slot-loading-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(2px);
      border-radius: 4px;
      z-index: 5;
      padding: 20px;
      text-align: center;
      box-sizing: border-box;
    }
    @media (prefers-color-scheme: dark) {
      .${PANE_CLASS} .tl-slot-loading-overlay {
        background: rgba(37, 37, 38, 0.9);
      }
    }
    .${PANE_CLASS} .tl-loading-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      background: rgba(246, 247, 249, 0.88);
      backdrop-filter: blur(2px);
      z-index: 10;
      padding: 20px;
      text-align: center;
    }
    @media (prefers-color-scheme: dark) {
      .${PANE_CLASS} .tl-loading-overlay {
        background: rgba(30, 30, 30, 0.88);
      }
    }
    .${PANE_CLASS} .tl-loading-overlay[hidden] {
      display: none !important;
    }
    .${PANE_CLASS} .tl-spinner {
      width: 22px;
      height: 22px;
      border: 2.5px solid rgba(10, 133, 163, 0.25);
      border-top-color: #0a85a3;
      border-radius: 50%;
      animation: tl-spin 0.8s linear infinite;
    }
    @keyframes tl-spin {
      to { transform: rotate(360deg); }
    }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

interface SplitViewSession {
  key: string;
  reader: any;
  attachment: Zotero.Item;
  destroy: () => void;
  refresh: () => void;
}

export class ReaderSplitViewController {
  private sessions = new Map<string, SplitViewSession>();
  private hooks: SendHooks = {};
  private splitPercent = 50;

  setHooks(hooks: SendHooks): void {
    this.hooks = hooks;
  }

  isOpen(reader: any): boolean {
    if (!reader) return false;
    return this.sessions.has(getReaderKey(reader));
  }

  toggle(reader: any): boolean {
    if (!reader) return false;
    const key = getReaderKey(reader);
    if (this.sessions.has(key)) {
      this.close(reader);
      return true;
    }
    return this.open(reader);
  }

  close(reader: any): void {
    if (!reader) return;
    const key = getReaderKey(reader);
    const session = this.sessions.get(key);
    if (session) {
      session.destroy();
      this.sessions.delete(key);
    }
  }

  destroyAll(): void {
    for (const session of this.sessions.values()) {
      try {
        session.destroy();
      } catch (err) {
        logger.debug("Split view destroy error", err);
      }
    }
    this.sessions.clear();
  }

  refreshAll(): void {
    for (const session of this.sessions.values()) {
      try {
        session.refresh();
      } catch {
        // Ignore
      }
    }
  }

  open(reader: any): boolean {
    if (!reader) return false;
    const key = getReaderKey(reader);
    const existing = this.sessions.get(key);
    if (existing) {
      existing.refresh();
      return true;
    }

    const uiWin = getReaderUiWindow(reader);
    const uiDoc = uiWin?.document;
    const internal = getInternalReader(reader);
    if (!uiWin || !uiDoc) {
      logger.warn("Reader UI window unavailable for split view");
      return false;
    }

    const attachment = reader?.itemID ? Zotero.Items.get(reader.itemID) : null;
    if (!attachment || !attachment.isAttachment()) {
      logger.warn("Reader attachment unavailable for split view");
      return false;
    }

    const splitContainer: HTMLElement | null =
      internal?._splitViewContainer ??
      internal?._primaryViewContainer?.parentElement ??
      (uiDoc.querySelector(".split-view, #split-view") as HTMLElement | null);

    if (!splitContainer || !splitContainer.parentElement) {
      logger.warn("Could not locate Zotero reader split container; falling back to ItemPane");
      return false;
    }

    ensureSplitStyles(uiDoc);

    // Collapse Zotero's right-hand Item Pane so 50:50 split gets full reader width
    try {
      const mainWin = Zotero.getMainWindow() as any;
      const contextSplitter = mainWin?.document?.getElementById("zotero-context-splitter");
      if (contextSplitter && contextSplitter.getAttribute("state") !== "collapsed") {
        contextSplitter.setAttribute("state", "collapsed");
      }
    } catch {
      // Ignore if popped-out reader window
    }

    const restoreFns: Array<() => void> = [];
    const saveStyle = (el: HTMLElement, prop: keyof CSSStyleDeclaration) => {
      const prev = el.style[prop];
      restoreFns.push(() => {
        (el.style as any)[prop] = prev;
      });
    };

    const splitter = uiDoc.createElement("div");
    splitter.className = SPLITTER_CLASS;
    splitter.title = "拖动调整双语分屏宽度";

    const pane = uiDoc.createElement("div");
    pane.className = PANE_CLASS;

    // Mount pane cleanly according to container layout
    const parentEl = splitContainer.parentElement;
    const parentStyle = uiWin.getComputedStyle(parentEl);
    const splitStyle = uiWin.getComputedStyle(splitContainer);
    const primaryViewEl = (internal?._primaryViewContainer ??
      uiDoc.querySelector("#primary-view, .primary-view")) as HTMLElement | null;

    let mountMode: "sibling-flex" | "inside-flex" | "absolute" = "absolute";
    let leftLayoutEl: HTMLElement = splitContainer;

    if (parentStyle && parentStyle.display.includes("flex") && parentStyle.flexDirection === "row") {
      mountMode = "sibling-flex";
      leftLayoutEl = splitContainer;
      saveStyle(splitContainer, "flex");
      saveStyle(splitContainer, "minWidth");
      splitContainer.style.flex = "1 1 0%";
      splitContainer.style.minWidth = "260px";
      pane.style.flex = `0 0 ${this.splitPercent}%`;
      splitContainer.after(splitter, pane);
    } else if (
      splitStyle &&
      splitStyle.display.includes("flex") &&
      splitStyle.flexDirection === "row" &&
      primaryViewEl &&
      splitContainer.contains(primaryViewEl)
    ) {
      mountMode = "inside-flex";
      leftLayoutEl = primaryViewEl;
      saveStyle(leftLayoutEl, "flex");
      saveStyle(leftLayoutEl, "minWidth");
      leftLayoutEl.style.flex = "1 1 0%";
      leftLayoutEl.style.minWidth = "260px";
      pane.style.flex = `0 0 ${this.splitPercent}%`;
      leftLayoutEl.after(splitter, pane);
    } else {
      mountMode = "absolute";
      leftLayoutEl = splitContainer;
      saveStyle(splitContainer, "width");
      saveStyle(splitContainer, "boxSizing");
      const isRootParent = parentEl === uiDoc.body || parentEl === uiDoc.documentElement;
      if (!isRootParent && (!parentStyle || parentStyle.position === "static")) {
        saveStyle(parentEl, "position");
        parentEl.style.position = "relative";
      }
      const absTop = isRootParent
        ? splitStyle?.position === "absolute" && splitStyle.top && splitStyle.top !== "auto"
          ? splitStyle.top
          : "41px"
        : "0";
      const absBottom = isRootParent
        ? splitStyle?.position === "absolute" && splitStyle.bottom && splitStyle.bottom !== "auto"
          ? splitStyle.bottom
          : "0"
        : "0";
      splitContainer.style.boxSizing = "border-box";
      splitContainer.style.width = `${100 - this.splitPercent}%`;
      splitter.style.position = "absolute";
      splitter.style.top = absTop;
      splitter.style.bottom = absBottom;
      splitter.style.right = `${this.splitPercent}%`;
      pane.style.position = "absolute";
      pane.style.top = absTop;
      pane.style.right = "0";
      pane.style.bottom = absBottom;
      pane.style.width = `${this.splitPercent}%`;
      parentEl.appendChild(splitter);
      parentEl.appendChild(pane);
    }

    const notifyPdfResize = () => {
      try {
        const pdfWin = getPdfViewerWindow(reader);
        const pdfContainer = pdfWin?.document?.getElementById("viewerContainer");
        if (pdfWin && pdfContainer && pdfContainer.offsetParent !== null) {
          pdfWin.dispatchEvent(new pdfWin.Event("resize"));
        }
      } catch {
        // Ignore
      }
    };

    // Build unified slim top bar so left PDF and right translation share the exact same top Y origin
    const topBar = uiDoc.createElement("div");
    topBar.className = TOPBAR_CLASS;

    const leftControls = uiDoc.createElement("div");
    leftControls.className = "tl-header-group";

    const rightControls = uiDoc.createElement("div");
    rightControls.className = "tl-header-group";

    let currentMode: TranslationViewMode = config.getTranslationViewMode();
    let currentStyle: TranslationStyle = config.getTranslationStyle();
    let currentLang: string = config.getTranslationTargetLanguage();
    let readingPage = getActiveReaderCurrentPage(reader);
    let syncEnabled = true;
    let autoTranslateOnFlip = false;
    let configEpoch = 0;
    let unconnectedShown = false;
    let lastSyncSource: "left" | "right" | null = null;
    let lastSyncAt = 0;
    let lastProgrammaticLeftTop: number | null = null;
    let lastProgrammaticRightTop: number | null = null;

    type SlotStatus = "idle" | "empty" | "loading" | "ready" | "error";
    interface PageSlot {
      pageNumber: number;
      el: HTMLDivElement;
      status: SlotStatus;
      entry: CachedPageTranslation | null;
      statusMsg: string;
      errorMsg: string;
      requestSeq: number;
      cardEl: HTMLElement | null;
      renderedMode: TranslationViewMode | null;
      abortController: AbortController | null;
      progressView: TranslationProgressViewHandle | null;
    }

    const slots = new Map<number, PageSlot>();

    const makeSelect = (options: Array<{ value: string; label: string }>, initial: string) => {
      const sel = uiDoc.createElement("select");
      sel.className = "tl-select";
      for (const opt of options) {
        const o = uiDoc.createElement("option");
        o.value = opt.value;
        o.textContent = opt.label;
        sel.appendChild(o);
      }
      sel.value = initial;
      return sel;
    };

    const modeSelect = makeSelect(
      [
        { value: "layout", label: "原版式对照" },
        { value: "text", label: "清爽文本" },
      ],
      currentMode,
    );
    const styleSelect = makeSelect(STYLE_OPTIONS, currentStyle);
    const langSelect = makeSelect(LANG_OPTIONS, currentLang);

    const pagePill = uiDoc.createElement("span");
    pagePill.className = "tl-page-pill";

    const getKnownTotalPages = (fallback?: number): number => {
      const pdfTotal = getPdfTotalPages(reader);
      if (pdfTotal && pdfTotal > 0) return pdfTotal;
      return Math.max(1, fallback ?? 0, readingPage, slots.size);
    };

    const updatePagePill = () => {
      const total = getPdfTotalPages(reader);
      pagePill.textContent = total ? `第 ${readingPage} / ${total} 页` : `第 ${readingPage} 页`;
    };

    const translateBtn = uiDoc.createElement("button");
    translateBtn.type = "button";
    translateBtn.className = "tl-btn tl-btn-primary";
    translateBtn.textContent = "翻译当前页";

    const refreshBtn = uiDoc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "tl-btn";
    refreshBtn.textContent = "重译";

    const syncLabel = uiDoc.createElement("label");
    syncLabel.className = "tl-toggle";
    syncLabel.title = "与左侧原版 PDF 同步缩放比例与连续滚动位置";
    const syncCb = uiDoc.createElement("input");
    syncCb.type = "checkbox";
    syncCb.checked = syncEnabled;
    syncLabel.append(syncCb, "1:1 联动");

    let autoLabel: HTMLLabelElement | null = null;
    if (AUTO_TRANSLATE_ON_FLIP_ENABLED) {
      autoLabel = uiDoc.createElement("label");
      autoLabel.className = "tl-toggle";
      autoLabel.title = "滑到未翻译页面时自动发起翻译";
      const autoCb = uiDoc.createElement("input");
      autoCb.type = "checkbox";
      autoCb.checked = autoTranslateOnFlip;
      autoCb.addEventListener("change", () => {
        autoTranslateOnFlip = AUTO_TRANSLATE_ON_FLIP_ENABLED && autoCb.checked;
      });
      autoLabel.append(autoCb, "翻页自动译");
    }

    const sendWebBtn = uiDoc.createElement("button");
    sendWebBtn.type = "button";
    sendWebBtn.className = "tl-btn tl-btn-ghost";
    sendWebBtn.textContent = "网页版精读 ↗";
    sendWebBtn.title =
      "发送到 ThinkLens 网页端：可划线批注、记笔记、导出笔记/译文、AI 对话与知识卡片（已翻译不重复扣额度）";

    const feedbackBtn = uiDoc.createElement("button");
    feedbackBtn.type = "button";
    feedbackBtn.className = "tl-btn tl-btn-ghost";
    feedbackBtn.textContent = "反馈";
    feedbackBtn.title = "前往 ThinkLens 网页端「帮助与反馈」（携带当前页码、模式与版本信息，不含论文内容）";

    const closeBtn = uiDoc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tl-btn tl-btn-ghost";
    closeBtn.textContent = "✕";
    closeBtn.title = "关闭 ThinkLens 双语分屏";

    const statusText = uiDoc.createElement("span");
    statusText.className = "tl-status-inline";
    const setStatusText = (msg: string) => {
      statusText.textContent = msg;
      statusText.title = msg;
    };
    setStatusText("准备就绪");

    leftControls.append(modeSelect, styleSelect, langSelect, pagePill, statusText);
    rightControls.append(translateBtn, refreshBtn, syncLabel);
    if (autoLabel) {
      rightControls.append(autoLabel);
    }
    rightControls.append(sendWebBtn, feedbackBtn, closeBtn);
    topBar.append(leftControls, rightControls);

    // Viewport & stage (continuous vertical multi-page stack matching PDF.js)
    const viewport = uiDoc.createElement("div");
    viewport.className = "tl-viewport";

    const stage = uiDoc.createElement("div");
    stage.className = "tl-stage";
    viewport.appendChild(stage);

    pane.appendChild(viewport);

    // Mount unified top bar across full split width in inside-flex mode (or reserve matching offset on left)
    const topBarHost: HTMLElement = mountMode === "inside-flex" ? splitContainer : leftLayoutEl;
    saveStyle(topBarHost, "paddingTop");
    saveStyle(topBarHost, "boxSizing");
    topBarHost.style.boxSizing = "border-box";
    if (mountMode === "inside-flex") {
      topBar.setAttribute("data-shared", "true");
      splitContainer.prepend(topBar);
    } else {
      pane.prepend(topBar);
    }

    let lastTopBarHeight = -1;
    const syncTopBarOffset = (triggerResize = false) => {
      const measured = Math.ceil(topBar.getBoundingClientRect().height);
      const h = measured > 0 ? measured : 36;
      if (h === lastTopBarHeight) return;
      lastTopBarHeight = h;
      topBarHost.style.paddingTop = `${h}px`;
      if (triggerResize) {
        notifyPdfResize();
      }
    };
    syncTopBarOffset(false);

    const updateHeaderForReadingPage = () => {
      updatePagePill();
      if (unconnectedShown) {
        setStatusText("未连接 ThinkLens 账号");
        translateBtn.disabled = true;
        refreshBtn.disabled = true;
        return;
      }
      const activeSlot = slots.get(readingPage);
      const loading = activeSlot?.status === "loading";
      translateBtn.disabled = loading;
      refreshBtn.disabled = loading;
      setStatusText(activeSlot?.statusMsg || `第 ${readingPage} 页`);
    };

    const getLeftLayoutSnapshot = () => {
      try {
        const pdfWin = getPdfViewerWindow(reader);
        const pdfDoc: Document | undefined = pdfWin?.document;
        const pdfContainer = pdfDoc?.getElementById("viewerContainer") as HTMLElement | null;
        if (!pdfContainer || pdfContainer.offsetParent === null) return null;

        const containerRect = pdfContainer.getBoundingClientRect();
        const scrollTop = pdfContainer.scrollTop;
        const pageNodes = pdfDoc!.querySelectorAll(".page[data-page-number]");
        const pages: Array<PageRectMetrics & { width: number }> = [];
        for (const node of pageNodes) {
          const el = node as HTMLElement;
          const pageNumber = Number(el.getAttribute("data-page-number"));
          if (!Number.isInteger(pageNumber) || pageNumber < 1) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          pages.push({
            pageNumber,
            top: rect.top - containerRect.top + scrollTop,
            width: rect.width,
            height: rect.height,
          });
        }
        if (pages.length === 0) return null;
        pages.sort((a, b) => a.pageNumber - b.pageNumber);

        let gap = 9;
        if (pages.length >= 2) {
          const measuredGap = pages[1].top - (pages[0].top + pages[0].height);
          if (measuredGap >= 0 && measuredGap < 120) gap = measuredGap;
        }
        const paddingTop = Math.max(0, pages[0].top);
        const totalPages = getKnownTotalPages(pages[pages.length - 1].pageNumber);

        return {
          pdfContainer,
          scrollTop,
          scrollHeight: pdfContainer.scrollHeight,
          clientHeight: pdfContainer.clientHeight,
          pages,
          gap,
          paddingTop,
          totalPages,
        };
      } catch {
        return null;
      }
    };

    const getRightLayoutSnapshot = () => {
      const vRect = viewport.getBoundingClientRect();
      const scrollTop = viewport.scrollTop;
      const pages: PageRectMetrics[] = [];
      for (const slot of slots.values()) {
        const rect = slot.el.getBoundingClientRect();
        if (rect.height <= 0) continue;
        pages.push({
          pageNumber: slot.pageNumber,
          top: rect.top - vRect.top + scrollTop,
          height: rect.height,
        });
      }
      pages.sort((a, b) => a.pageNumber - b.pageNumber);
      return {
        scrollTop,
        scrollHeight: viewport.scrollHeight,
        clientHeight: viewport.clientHeight,
        pages,
      };
    };

    const applySlotGeometry = () => {
      if (unconnectedShown) return;
      const left = syncEnabled ? getLeftLayoutSnapshot() : null;
      const leftByPage = new Map<number, { width: number; height: number }>();
      let fallbackSize: { width: number; height: number } | null = null;
      if (left) {
        for (const p of left.pages) {
          leftByPage.set(p.pageNumber, { width: p.width, height: p.height });
        }
        const first = left.pages[0];
        fallbackSize = { width: first.width, height: first.height };
      }

      if (syncEnabled && left && currentMode === "layout") {
        stage.style.gap = `${Math.round(left.gap)}px`;
        stage.style.paddingTop = `${Math.round(left.paddingTop)}px`;
        stage.style.paddingBottom = `${Math.max(24, Math.round(left.gap * 2))}px`;
      } else if (currentMode === "text") {
        stage.style.gap = "16px";
        stage.style.paddingTop = "12px";
        stage.style.paddingBottom = "28px";
      } else {
        stage.style.gap = "";
        stage.style.paddingTop = "";
        stage.style.paddingBottom = "";
      }

      for (const slot of slots.values()) {
        if (syncEnabled && left && currentMode === "layout") {
          const size = leftByPage.get(slot.pageNumber) ?? fallbackSize;
          if (size && size.width >= 180 && size.height >= 120) {
            const targetWidth = Math.round(size.width);
            const targetHeight = Math.round(size.height);
            slot.el.setAttribute("data-exact-scale", "true");
            slot.el.style.width = `${targetWidth}px`;
            slot.el.style.minHeight = `${targetHeight}px`;
            if (slot.status === "ready") {
              slot.el.style.height = "";
              if (slot.cardEl) {
                slot.cardEl.setAttribute("data-exact-scale", "true");
                slot.cardEl.style.width = "100%";
              }
            } else {
              slot.el.style.height = `${targetHeight}px`;
            }
            continue;
          }
        }

        slot.el.removeAttribute("data-exact-scale");
        slot.el.style.width = "";
        slot.el.style.minHeight = "";
        slot.el.style.height = "";
        if (slot.cardEl) {
          slot.cardEl.removeAttribute("data-exact-scale");
          slot.cardEl.style.width = "";
        }
      }
    };

    const syncScrollFromLeft = (force = false) => {
      if (!syncEnabled || unconnectedShown) return;
      if (!force && lastSyncSource === "right" && Date.now() - lastSyncAt < 120) return;

      const left = getLeftLayoutSnapshot();
      if (!left) return;
      applySlotGeometry();
      const right = getRightLayoutSnapshot();
      if (right.pages.length === 0) return;

      const sourceMaxScroll = Math.max(0, left.scrollHeight - left.clientHeight);
      const targetMaxScroll = Math.max(0, right.scrollHeight - right.clientHeight);
      if (targetMaxScroll <= 0) return;

      const anchor = computeScrollAnchor(left.scrollTop, left.pages);
      if (!anchor) return;
      const sourceAtBottom = sourceMaxScroll > 0 && left.scrollTop >= sourceMaxScroll - 2;
      const targetTop = computeTargetScrollTop(anchor, right.pages, targetMaxScroll, sourceAtBottom);

      if (Math.abs(viewport.scrollTop - targetTop) >= 1) {
        lastSyncSource = "left";
        lastSyncAt = Date.now();
        lastProgrammaticRightTop = targetTop;
        viewport.scrollTop = targetTop;
      }
    };

    const syncScrollFromRight = () => {
      if (unconnectedShown) return;
      const right = getRightLayoutSnapshot();
      if (right.pages.length === 0) return;

      const dominant = pickDominantPage(right.scrollTop, right.clientHeight, right.pages);
      if (dominant !== null && dominant !== readingPage) {
        readingPage = dominant;
        updateHeaderForReadingPage();
        void ensureWindowLoaded(readingPage, true);
      }

      if (!syncEnabled) return;
      const left = getLeftLayoutSnapshot();
      if (!left) return;

      const sourceMaxScroll = Math.max(0, right.scrollHeight - right.clientHeight);
      const targetMaxScroll = Math.max(0, left.scrollHeight - left.clientHeight);
      if (sourceMaxScroll <= 0 || targetMaxScroll <= 0) return;

      const anchor = computeScrollAnchor(right.scrollTop, right.pages);
      if (!anchor) return;
      const sourceAtBottom = right.scrollTop >= sourceMaxScroll - 2;
      const targetTop = computeTargetScrollTop(anchor, left.pages, targetMaxScroll, sourceAtBottom);

      if (Math.abs(left.pdfContainer.scrollTop - targetTop) >= 1) {
        lastSyncSource = "right";
        lastSyncAt = Date.now();
        lastProgrammaticLeftTop = targetTop;
        left.pdfContainer.scrollTop = targetTop;
      }
    };

    const openFeedbackPage = (
      source: "zotero_reader" | "zotero_reader_error",
      page: number,
    ) => {
      const userId = authService.getSnapshot().user?.id;
      openExternalUrl(
        config.getFeedbackUrl({
          source,
          expectedUserId: userId,
          pluginVersion: PLUGIN_VERSION,
          zoteroVersion: getZoteroVersion(),
          page,
          mode: currentMode,
        }),
      );
    };

    const buildPlaceholderCard = (
      titleText: string,
      descText: string,
      buttonLabel?: string,
      onButtonClick?: () => void,
      isError = false,
      secondaryButtonLabel?: string,
      onSecondaryButtonClick?: () => void,
    ): HTMLElement => {
      const wrap = uiDoc.createElement("div");
      wrap.className = "tl-slot-placeholder";

      const card = uiDoc.createElement("div");
      card.className = "tl-empty-card";

      const title = uiDoc.createElement("div");
      title.style.fontWeight = "600";
      title.style.fontSize = "13px";
      if (isError) title.style.color = "#dc2626";
      title.textContent = titleText;
      card.appendChild(title);

      if (descText) {
        const desc = uiDoc.createElement("div");
        desc.style.opacity = isError ? "0.85" : "0.75";
        desc.textContent = descText;
        card.appendChild(desc);
      }

      if ((buttonLabel && onButtonClick) || (secondaryButtonLabel && onSecondaryButtonClick)) {
        const actions = uiDoc.createElement("div");
        actions.className = "tl-empty-actions";
        if (buttonLabel && onButtonClick) {
          const btn = uiDoc.createElement("button");
          btn.type = "button";
          btn.className = "tl-btn tl-btn-primary";
          btn.textContent = buttonLabel;
          btn.addEventListener("click", onButtonClick);
          actions.appendChild(btn);
        }
        if (secondaryButtonLabel && onSecondaryButtonClick) {
          const secondaryBtn = uiDoc.createElement("button");
          secondaryBtn.type = "button";
          secondaryBtn.className = "tl-btn tl-btn-ghost";
          secondaryBtn.textContent = secondaryButtonLabel;
          secondaryBtn.addEventListener("click", onSecondaryButtonClick);
          actions.appendChild(secondaryBtn);
        }
        card.appendChild(actions);
      }

      wrap.appendChild(card);
      return wrap;
    };

    const disposeSlotLoading = (slot: PageSlot) => {
      if (slot.progressView) {
        slot.progressView.dispose();
        slot.progressView = null;
      }
      const existing = slot.el.querySelector(".tl-slot-loading-overlay");
      if (existing) existing.remove();
    };

    const abortSlotRequest = (slot: PageSlot) => {
      if (slot.abortController) {
        slot.abortController.abort();
        slot.abortController = null;
      }
      disposeSlotLoading(slot);
    };

    const abortAllSlots = () => {
      for (const slot of slots.values()) {
        abortSlotRequest(slot);
      }
    };

    const renderSlotIdle = (slot: PageSlot) => {
      disposeSlotLoading(slot);
      slot.status = "idle";
      slot.entry = null;
      slot.cardEl = null;
      slot.renderedMode = null;
      slot.statusMsg = `第 ${slot.pageNumber} 页 · 等待加载本地缓存`;
      slot.errorMsg = "";
      slot.el.textContent = "";
      slot.el.appendChild(
        buildPlaceholderCard(
          `第 ${slot.pageNumber} 页`,
          "滑动至此自动检查本地缓存，或直接点击翻译。",
          `翻译第 ${slot.pageNumber} 页`,
          () => void runTranslatePage(slot.pageNumber, false),
        ),
      );
      if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
    };

    const renderSlotEmpty = (slot: PageSlot) => {
      disposeSlotLoading(slot);
      slot.status = "empty";
      slot.entry = null;
      slot.cardEl = null;
      slot.renderedMode = null;
      slot.statusMsg = `第 ${slot.pageNumber} 页尚未翻译（本地按页翻译，不上传整篇 PDF）`;
      slot.errorMsg = "";
      slot.el.textContent = "";
      slot.el.appendChild(
        buildPlaceholderCard(
          `第 ${slot.pageNumber} 页尚未翻译`,
          currentMode === "layout"
            ? "将当前页 PDF 和文件指纹发送给翻译服务，保留图表与公式，译文缓存在本机。"
            : "将当前页文字和文件指纹发送给翻译服务，译文缓存在本机。",
          `翻译第 ${slot.pageNumber} 页`,
          () => void runTranslatePage(slot.pageNumber, false),
        ),
      );
      applySlotGeometry();
      if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
    };

    const renderSlotError = (slot: PageSlot, errorMessage: string) => {
      disposeSlotLoading(slot);
      slot.status = "error";
      slot.entry = null;
      slot.cardEl = null;
      slot.renderedMode = null;
      slot.statusMsg = `第 ${slot.pageNumber} 页翻译失败`;
      slot.errorMsg = errorMessage;
      slot.el.textContent = "";
      slot.el.appendChild(
        buildPlaceholderCard(
          `第 ${slot.pageNumber} 页翻译失败`,
          errorMessage,
          `重试第 ${slot.pageNumber} 页`,
          () => void runTranslatePage(slot.pageNumber, false),
          true,
          "反馈此页问题 ↗",
          () => openFeedbackPage("zotero_reader_error", slot.pageNumber),
        ),
      );
      applySlotGeometry();
      if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
    };

    const renderSlotLoading = (
      slot: PageSlot,
      opts: {
        mode: TranslationViewMode;
        onCancel: () => void;
        onSwitchToText: () => void;
      },
    ): TranslationProgressViewHandle => {
      slot.status = "loading";
      if (!slot.el.firstElementChild) {
        slot.el.appendChild(
          buildPlaceholderCard(`正在处理第 ${slot.pageNumber} 页`, "正在准备本地翻译…"),
        );
      }
      disposeSlotLoading(slot);
      const overlay = uiDoc.createElement("div");
      overlay.className = "tl-slot-loading-overlay";
      const progressView = createTranslationProgressView({
        doc: uiDoc,
        win: uiWin,
        pageNumber: slot.pageNumber,
        mode: opts.mode,
        onCompactStatus: (compactText) => {
          if (slot.status !== "loading") return;
          slot.statusMsg = compactText;
          if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
        },
        onCancel: opts.onCancel,
        onSwitchToText: opts.mode === "layout" ? opts.onSwitchToText : undefined,
      });
      slot.progressView = progressView;
      overlay.appendChild(progressView.element);
      slot.el.appendChild(overlay);
      if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
      return progressView;
    };

    const renderSlotEntry = (slot: PageSlot, entry: CachedPageTranslation, statusMsg: string) => {
      disposeSlotLoading(slot);
      slot.status = "ready";
      slot.entry = entry;
      slot.renderedMode = entry.hasLayout && entry.imageDataUrl ? "layout" : "text";
      slot.statusMsg = statusMsg;
      slot.errorMsg = "";
      slot.el.textContent = "";
      slot.cardEl = null;

      if (entry.hasLayout && entry.imageDataUrl) {
        const card = uiDoc.createElement("div");
        card.className = "tl-page-card";
        const img = uiDoc.createElement("img");
        img.className = "tl-layout-img";
        img.src = entry.imageDataUrl;
        img.alt = `第 ${entry.pageNumber} 页原版式译文`;
        img.addEventListener("load", () => {
          applySlotGeometry();
          if (lastSyncSource !== "right") {
            syncScrollFromLeft(true);
          }
        });
        card.appendChild(img);
        slot.el.appendChild(card);
        slot.cardEl = card;
      } else {
        const htmlWrap = uiDoc.createElement("div");
        htmlWrap.className = "tl-text-wrap";
        const safeHtml = sanitizeHtmlForZoteroNote(entry.html || "");
        const parser = new DOMParser();
        const parsed = parser.parseFromString(`<div>${safeHtml}</div>`, "text/html");
        const rootNode = parsed.body.firstElementChild;
        if (rootNode) {
          for (const child of rootNode.childNodes) {
            if (child) htmlWrap.appendChild(uiDoc.importNode(child, true));
          }
        }
        slot.el.appendChild(htmlWrap);
      }

      applySlotGeometry();
      if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
      uiWin.requestAnimationFrame(() => {
        if (lastSyncSource !== "right") {
          syncScrollFromLeft(true);
        }
      });
    };

    const ensureSlots = (count: number): boolean => {
      const target = Math.max(1, count);
      let changed = false;
      for (let p = 1; p <= target; p += 1) {
        if (!slots.has(p)) {
          const el = uiDoc.createElement("div");
          el.className = "tl-page-slot";
          el.setAttribute("data-page-number", String(p));
          const slot: PageSlot = {
            pageNumber: p,
            el,
            status: "idle",
            entry: null,
            statusMsg: "",
            errorMsg: "",
            requestSeq: 0,
            cardEl: null,
            renderedMode: null,
            abortController: null,
            progressView: null,
          };
          slots.set(p, slot);
          stage.appendChild(el);
          renderSlotIdle(slot);
          changed = true;
        }
      }
      if (changed) {
        applySlotGeometry();
      }
      return changed;
    };

    const renderUnconnectedState = () => {
      unconnectedShown = true;
      configEpoch += 1;
      abortAllSlots();
      slots.clear();
      stage.textContent = "";
      stage.style.gap = "";
      stage.style.paddingTop = "";
      stage.style.paddingBottom = "";
      updateHeaderForReadingPage();

      const card = uiDoc.createElement("div");
      card.className = "tl-empty-card";
      const msg = uiDoc.createElement("div");
      msg.textContent = "连接 ThinkLens 账号后，即可在 Zotero 内 1:1 对照翻译（不上传整篇 PDF）。";
      const row = uiDoc.createElement("div");
      row.className = "tl-header-group";

      const connectBtn = uiDoc.createElement("button");
      connectBtn.type = "button";
      connectBtn.className = "tl-btn tl-btn-primary";
      connectBtn.textContent = "连接 ThinkLens";
      connectBtn.addEventListener("click", () => this.hooks.onReconnect?.());

      const settingsBtn = uiDoc.createElement("button");
      settingsBtn.type = "button";
      settingsBtn.className = "tl-btn";
      settingsBtn.textContent = "打开设置";
      settingsBtn.addEventListener("click", () => this.hooks.onOpenSettings?.());

      row.append(connectBtn, settingsBtn);
      card.append(msg, row);
      stage.appendChild(card);
    };

    const canAutoTranslateOnFlip = () =>
      AUTO_TRANSLATE_ON_FLIP_ENABLED && autoTranslateOnFlip;

    const loadSlotCache = async (pageNumber: number, allowAutoTranslate: boolean) => {
      const serverOrigin = config.getServerOrigin();
      if (!config.getCachedUser(serverOrigin)) {
        renderUnconnectedState();
        return;
      }
      ensureSlots(getKnownTotalPages(pageNumber));
      const slot = slots.get(pageNumber);
      if (!slot) return;
      if (slot.status === "loading" || slot.status === "ready" || slot.status === "empty") {
        if (slot.status === "empty" && allowAutoTranslate && canAutoTranslateOnFlip()) {
          void runTranslatePage(pageNumber, false);
        }
        return;
      }

      const myEpoch = configEpoch;
      const mySeq = ++slot.requestSeq;
      const cached = await getCachedTranslationForPage({
        attachment,
        pageNumber,
        mode: currentMode,
        targetLanguage: currentLang,
        style: currentStyle,
      });

      if (myEpoch !== configEpoch || mySeq !== slot.requestSeq) return;
      if (cached) {
        renderSlotEntry(slot, cached, `第 ${pageNumber} 页 · 已命中本地缓存（0 请求）`);
      } else {
        renderSlotEmpty(slot);
        if (allowAutoTranslate && canAutoTranslateOnFlip()) {
          void runTranslatePage(pageNumber, false);
        }
      }
    };

    const ensureWindowLoaded = async (centerPage: number, allowAutoTranslateCenter: boolean) => {
      const serverOrigin = config.getServerOrigin();
      if (!config.getCachedUser(serverOrigin)) {
        renderUnconnectedState();
        return;
      }
      unconnectedShown = false;
      const total = getKnownTotalPages(centerPage);
      ensureSlots(total);
      const clampedCenter = clamp(Math.max(1, centerPage), 1, total);

      await loadSlotCache(clampedCenter, allowAutoTranslateCenter);

      const neighbors: number[] = [];
      for (const offset of [1, -1, 2]) {
        const p = clampedCenter + offset;
        if (p >= 1 && p <= total) neighbors.push(p);
      }
      await Promise.all(neighbors.map((p) => loadSlotCache(p, false)));
    };

    const runTranslatePage = async (pageNumber: number, forceRefresh: boolean) => {
      const serverOrigin = config.getServerOrigin();
      if (!config.getCachedUser(serverOrigin)) {
        renderUnconnectedState();
        return;
      }
      unconnectedShown = false;
      const targetPage = Math.max(1, pageNumber);
      ensureSlots(getKnownTotalPages(targetPage));
      const slot = slots.get(targetPage);
      if (!slot) return;

      abortSlotRequest(slot);
      const controller = createAbortController();
      slot.abortController = controller;
      const requestMode = currentMode;
      const myEpoch = configEpoch;
      const mySeq = ++slot.requestSeq;

      let progressView: TranslationProgressViewHandle;
      try {
        progressView = renderSlotLoading(slot, {
          mode: requestMode,
          onCancel: () => {
            controller.abort();
          },
          onSwitchToText: () => {
            if (destroyed) return;
            controller.abort();
            currentMode = "text";
            config.setTranslationViewMode("text");
            modeSelect.value = "text";
            void resetAndLoadAll(targetPage, true).then(() => {
              if (!destroyed && currentMode === "text") {
                void runTranslatePage(targetPage, false);
              }
            });
          },
        });
      } catch (err: any) {
        logger.error("Failed to render translation loading view", err);
        slot.abortController = null;
        renderSlotError(slot, err?.message || "启动翻译界面失败，请重试。");
        return;
      }

      try {
        const res = await translateReaderPageStateless({
          attachment,
          reader,
          pageNumber: targetPage,
          mode: requestMode,
          targetLanguage: currentLang,
          style: currentStyle,
          forceRefresh,
          signal: controller.signal,
          onProgress: (evt) => {
            if (myEpoch !== configEpoch || mySeq !== slot.requestSeq) return;
            progressView.update(evt);
          },
        });
        if (myEpoch !== configEpoch || mySeq !== slot.requestSeq) return;
        const label = res.fromLocalCache
          ? `第 ${targetPage} 页 · 已命中本地缓存（0 请求）`
          : res.fellBackToText && res.fallbackNotice
            ? `第 ${targetPage} 页 · ${res.fallbackNotice}（已缓存至本机）`
            : `第 ${targetPage} 页翻译完成（已缓存至本机）`;
        renderSlotEntry(slot, res.entry, label);
      } catch (err: any) {
        if (myEpoch !== configEpoch || mySeq !== slot.requestSeq) return;
        if (err instanceof CancelledError || controller.signal.aborted) {
          if (slot.entry) {
            disposeSlotLoading(slot);
            slot.status = "ready";
            slot.statusMsg = `第 ${targetPage} 页 · 已取消重译（保留上次译文）`;
          } else {
            renderSlotEmpty(slot);
            slot.statusMsg = `第 ${targetPage} 页 · 已取消翻译`;
          }
          if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
          return;
        }
        renderSlotError(slot, err?.message || "翻译失败，请检查网络连接后重试。");
      } finally {
        if (myEpoch === configEpoch && mySeq === slot.requestSeq) {
          slot.abortController = null;
          disposeSlotLoading(slot);
          if (slot.pageNumber === readingPage) updateHeaderForReadingPage();
        }
      }
    };

    const resetAndLoadAll = async (targetPage: number, alignFromLeft = true) => {
      const serverOrigin = config.getServerOrigin();
      readingPage = Math.max(1, targetPage);
      if (!config.getCachedUser(serverOrigin)) {
        renderUnconnectedState();
        return;
      }
      unconnectedShown = false;
      configEpoch += 1;
      abortAllSlots();
      slots.clear();
      stage.textContent = "";
      ensureSlots(getKnownTotalPages(readingPage));
      updateHeaderForReadingPage();
      await ensureWindowLoaded(readingPage, false);
      if (alignFromLeft) {
        uiWin.requestAnimationFrame(() => syncScrollFromLeft(true));
      }
    };

    // Wire UI controls
    translateBtn.addEventListener("click", () => void runTranslatePage(readingPage, false));
    refreshBtn.addEventListener("click", () => void runTranslatePage(readingPage, true));

    modeSelect.addEventListener("change", () => {
      currentMode = modeSelect.value === "text" ? "text" : "layout";
      config.setTranslationViewMode(currentMode);
      void resetAndLoadAll(readingPage, true);
    });
    styleSelect.addEventListener("change", () => {
      currentStyle = styleSelect.value as TranslationStyle;
      config.setTranslationStyle(currentStyle);
      void resetAndLoadAll(readingPage, true);
    });
    langSelect.addEventListener("change", () => {
      currentLang = langSelect.value;
      config.setTranslationTargetLanguage(currentLang);
      void resetAndLoadAll(readingPage, true);
    });
    syncCb.addEventListener("change", () => {
      syncEnabled = syncCb.checked;
      applySlotGeometry();
      if (syncEnabled) syncScrollFromLeft(true);
    });
    sendWebBtn.addEventListener("click", () => {
      const targetItem = attachment.parentID ? Zotero.Items.get(attachment.parentID) || attachment : attachment;
      void sendItemsToThinkLens([targetItem], config.getDefaultOpenView(), this.hooks);
    });
    feedbackBtn.addEventListener("click", () => {
      openFeedbackPage("zotero_reader", readingPage);
    });
    closeBtn.addEventListener("click", () => {
      this.close(reader);
    });

    // Draggable splitter (disable iframe pointer-events while dragging so events never stall)
    let dragging = false;
    let savedLeftPointerEvents = "";
    const stopDragging = () => {
      if (!dragging) return;
      dragging = false;
      splitter.removeAttribute("data-dragging");
      uiDoc.body.style.cursor = "";
      leftLayoutEl.style.pointerEvents = savedLeftPointerEvents;
      notifyPdfResize();
      uiWin.setTimeout(() => {
        applySlotGeometry();
        syncScrollFromLeft(true);
      }, 60);
    };
    const onPointerMove = (e: MouseEvent) => {
      if (!dragging) return;
      const leftRect = leftLayoutEl.getBoundingClientRect();
      const paneRect = pane.getBoundingClientRect();
      const totalWidth = paneRect.right - leftRect.left;
      if (totalWidth < 400) return;
      const rightWidth = paneRect.right - e.clientX;
      const pct = Math.max(28, Math.min(72, Math.round((rightWidth / totalWidth) * 100)));
      this.splitPercent = pct;
      if (mountMode === "absolute") {
        splitContainer.style.width = `${100 - pct}%`;
        splitter.style.right = `${pct}%`;
        pane.style.width = `${pct}%`;
      } else {
        pane.style.flex = `0 0 ${pct}%`;
      }
      applySlotGeometry();
    };
    const onPointerUp = () => stopDragging();
    const onSplitterDown = (e: MouseEvent) => {
      e.preventDefault();
      dragging = true;
      savedLeftPointerEvents = leftLayoutEl.style.pointerEvents;
      leftLayoutEl.style.pointerEvents = "none";
      splitter.setAttribute("data-dragging", "true");
      uiDoc.body.style.cursor = "col-resize";
    };
    splitter.addEventListener("mousedown", onSplitterDown);
    uiWin.addEventListener("mousemove", onPointerMove);
    uiWin.addEventListener("mouseup", onPointerUp);
    uiWin.addEventListener("blur", onPointerUp);

    // Bidirectional continuous scroll listener on right viewport
    let rightScrollRaf: number | null = null;
    const onRightScroll = () => {
      if (
        lastSyncSource === "left" &&
        Date.now() - lastSyncAt < 120 &&
        lastProgrammaticRightTop !== null &&
        Math.abs(viewport.scrollTop - lastProgrammaticRightTop) <= 2
      ) {
        return;
      }
      if (rightScrollRaf !== null) return;
      rightScrollRaf = uiWin.requestAnimationFrame(() => {
        rightScrollRaf = null;
        syncScrollFromRight();
      });
    };
    viewport.addEventListener("scroll", onRightScroll, { passive: true });

    // Attach to PDF.js eventBus & #viewerContainer scroll
    const cleanupPdfListeners: Array<() => void> = [];
    let pdfAttached = false;
    let leftScrollRaf: number | null = null;

    const attachPdfListeners = () => {
      if (pdfAttached) return;
      const pdfWin = getPdfViewerWindow(reader);
      const pdfDoc: Document | undefined = pdfWin?.document;
      const pdfContainer = pdfDoc?.getElementById("viewerContainer");
      const eventBus = pdfWin?.PDFViewerApplication?.eventBus;
      if (!pdfWin || !pdfContainer) return;

      pdfAttached = true;

      const handlePageChange = (nextPage: number, fromRightRecent: boolean) => {
        if (!Number.isInteger(nextPage) || nextPage < 1) return;
        const expanded = ensureSlots(getKnownTotalPages(nextPage));
        if (nextPage !== readingPage || expanded) {
          readingPage = nextPage;
          updateHeaderForReadingPage();
          void ensureWindowLoaded(nextPage, true);
        }
        if (!fromRightRecent) {
          syncScrollFromLeft(true);
        }
      };

      const onPageChanging = (evt: any) => {
        const nextPage = Number(evt?.pageNumber || getActiveReaderCurrentPage(reader));
        const fromRightRecent = lastSyncSource === "right" && Date.now() - lastSyncAt < 250;
        handlePageChange(nextPage, fromRightRecent);
      };

      const onScaleOrRender = () => {
        uiWin.requestAnimationFrame(() => {
          ensureSlots(getKnownTotalPages(readingPage));
          applySlotGeometry();
          if (lastSyncSource !== "right" || Date.now() - lastSyncAt > 200) {
            syncScrollFromLeft();
          }
        });
      };

      if (eventBus && typeof eventBus.on === "function") {
        eventBus.on("pagechanging", onPageChanging);
        eventBus.on("scalechanging", onScaleOrRender);
        eventBus.on("pagerendered", onScaleOrRender);
        cleanupPdfListeners.push(() => {
          try {
            eventBus.off?.("pagechanging", onPageChanging);
            eventBus.off?.("scalechanging", onScaleOrRender);
            eventBus.off?.("pagerendered", onScaleOrRender);
          } catch {
            // Ignore
          }
        });
      }

      const onLeftScroll = () => {
        if (
          lastSyncSource === "right" &&
          Date.now() - lastSyncAt < 120 &&
          lastProgrammaticLeftTop !== null &&
          Math.abs(pdfContainer.scrollTop - lastProgrammaticLeftTop) <= 2
        ) {
          return;
        }
        if (leftScrollRaf !== null) return;
        leftScrollRaf = uiWin.requestAnimationFrame(() => {
          leftScrollRaf = null;
          const activePage = getActiveReaderCurrentPage(reader);
          if (activePage !== readingPage) {
            handlePageChange(activePage, false);
            return;
          }
          syncScrollFromLeft(true);
        });
      };
      pdfContainer.addEventListener("scroll", onLeftScroll, { passive: true });
      cleanupPdfListeners.push(() => {
        try {
          pdfContainer.removeEventListener("scroll", onLeftScroll);
        } catch {
          // Ignore
        }
      });

      const onPdfResize = () => {
        uiWin.requestAnimationFrame(() => {
          ensureSlots(getKnownTotalPages(readingPage));
          applySlotGeometry();
          syncScrollFromLeft(true);
        });
      };
      pdfWin.addEventListener("resize", onPdfResize);
      cleanupPdfListeners.push(() => {
        try {
          pdfWin.removeEventListener("resize", onPdfResize);
        } catch {
          // Ignore
        }
      });
    };

    attachPdfListeners();
    // Retry briefly if PDF.js iframe was still initializing when split view opened
    let attachRetryTimer: ReturnType<typeof setInterval> | null = null;
    if (!pdfAttached) {
      let attempts = 0;
      attachRetryTimer = setInterval(() => {
        attempts += 1;
        attachPdfListeners();
        if (pdfAttached || attempts >= 20) {
          if (attachRetryTimer) clearInterval(attachRetryTimer);
          attachRetryTimer = null;
          if (pdfAttached) {
            ensureSlots(getKnownTotalPages(getActiveReaderCurrentPage(reader)));
            applySlotGeometry();
            void ensureWindowLoaded(getActiveReaderCurrentPage(reader), false);
            uiWin.requestAnimationFrame(() => syncScrollFromLeft(true));
          }
        }
      }, 250);
    }

    // Keep left & right viewport top origins locked even if the top bar wraps on narrow windows
    let topBarResizeObserver: ResizeObserver | null = null;
    try {
      const RO = (uiWin as any).ResizeObserver;
      if (typeof RO === "function") {
        topBarResizeObserver = new RO(() => {
          const prev = lastTopBarHeight;
          syncTopBarOffset(true);
          if (lastTopBarHeight !== prev) {
            uiWin.requestAnimationFrame(() => {
              applySlotGeometry();
              syncScrollFromLeft(true);
            });
          }
        });
        topBarResizeObserver?.observe(topBar);
      }
    } catch {
      topBarResizeObserver = null;
    }

    const onWinUnload = () => {
      this.sessions.delete(key);
      destroy();
    };
    uiWin.addEventListener("unload", onWinUnload, { once: true });

    let destroyed = false;
    const destroy = () => {
      if (destroyed) return;
      destroyed = true;
      configEpoch += 1;
      try {
        topBarResizeObserver?.disconnect();
        topBarResizeObserver = null;
      } catch {
        // Ignore
      }
      if (attachRetryTimer) {
        clearInterval(attachRetryTimer);
        attachRetryTimer = null;
      }
      if (rightScrollRaf !== null) {
        uiWin.cancelAnimationFrame(rightScrollRaf);
        rightScrollRaf = null;
      }
      if (leftScrollRaf !== null) {
        uiWin.cancelAnimationFrame(leftScrollRaf);
        leftScrollRaf = null;
      }
      abortAllSlots();
      slots.clear();
      for (const fn of cleanupPdfListeners) {
        try {
          fn();
        } catch {
          // Ignore
        }
      }
      try {
        splitter.removeEventListener("mousedown", onSplitterDown);
        uiWin.removeEventListener("mousemove", onPointerMove);
        uiWin.removeEventListener("mouseup", onPointerUp);
        uiWin.removeEventListener("blur", onPointerUp);
        uiWin.removeEventListener("unload", onWinUnload);
        viewport.removeEventListener("scroll", onRightScroll);
        uiDoc.body.style.cursor = "";
        if (dragging) {
          leftLayoutEl.style.pointerEvents = savedLeftPointerEvents;
        }
      } catch {
        // Ignore
      }
      try {
        topBar.remove();
        splitter.remove();
        pane.remove();
      } catch {
        // Ignore
      }
      for (const restore of restoreFns) {
        try {
          restore();
        } catch {
          // Ignore
        }
      }
      notifyPdfResize();
    };

    const session: SplitViewSession = {
      key,
      reader,
      attachment,
      destroy,
      refresh: () => {
        void resetAndLoadAll(getActiveReaderCurrentPage(reader), true);
      },
    };

    this.sessions.set(key, session);

    // Trigger PDF.js layout refit after split mounts, then load continuous slots & sync position
    uiWin.requestAnimationFrame(() => {
      notifyPdfResize();
      void resetAndLoadAll(getActiveReaderCurrentPage(reader), true);
    });

    return true;
  }
}

export const readerSplitView = new ReaderSplitViewController();
