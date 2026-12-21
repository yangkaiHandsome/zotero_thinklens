import { trialHint, trialRemaining } from "../auth/pageTrial";
import { syncApi } from "../api/syncApi";
import { authService } from "../auth/authService";
import { ADDON_ID, config } from "../config";
import { syncIndexStore } from "../storage/syncIndexStore";
import { resolvePdfTargetForItem } from "../sync/attachmentResolver";
import { getActiveReaderCurrentPage } from "../sync/localPdfPageExtractor";
import { sanitizeHtmlForZoteroNote } from "../sync/noteHtmlConverter";
import { pullNotesForItems } from "../sync/pullFromThinkLens";
import { sendItemsToThinkLens, type SendHooks } from "../sync/sendToThinkLens";
import {
  getCachedTranslationForPage,
  translateReaderPageStateless,
} from "../sync/translateService";
import type {
  CachedPageTranslation,
  TranslationStyle,
  TranslationViewMode,
  UserInfo,
} from "../types";
import { createAbortController } from "../utils/abort";
import { CancelledError } from "../utils/errors";
import { logger } from "../utils/logger";
import { openExternalUrl, promptConfirm } from "../utils/zoteroCompat";
import { readerSplitView } from "./readerSplitView";
import {
  createTranslationProgressView,
  type TranslationProgressViewHandle,
} from "./translationProgress";

const HEADER_ICON_LIGHT = "chrome://thinklens/content/icons/icon-16-light.svg";
const HEADER_ICON_DARK = "chrome://thinklens/content/icons/icon-16-dark.svg";
const SIDENAV_ICON_LIGHT = "chrome://thinklens/content/icons/icon-20-light.svg";
const SIDENAV_ICON_DARK = "chrome://thinklens/content/icons/icon-20-dark.svg";
const PANE_STYLE_ID = "thinklens-item-pane-style";
const SVG_NS = "http://www.w3.org/2000/svg";

type PaneIconName = "split" | "upload" | "external" | "download" | "refresh";
type PaneBtnVariant = "primary" | "default" | "danger" | "danger-text" | "subtle";

function ensureItemPaneStyles(doc: Document): void {
  if (doc.getElementById(PANE_STYLE_ID)) return;
  const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.id = PANE_STYLE_ID;
  style.textContent = `
    .tl-ip-root {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 6px 2px 10px;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei", sans-serif;
      font-size: 12px;
      line-height: 1.45;
      color: var(--fill-primary, inherit);
      -moz-osx-font-smoothing: grayscale;
      box-sizing: border-box;
    }
    .tl-ip-root--reader {
      gap: 8px;
      padding: 6px 2px 8px;
      line-height: 1.5;
    }
    .tl-ip-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .tl-ip-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .tl-ip-divider {
      height: 1px;
      margin: 0;
      border: 0;
      background: rgba(128, 128, 128, 0.14);
    }
    .tl-ip-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 5px 10px;
      border-radius: 7px;
      border: 1px solid rgba(128, 128, 128, 0.18);
      background: rgba(128, 128, 128, 0.08);
      color: inherit;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 1.2;
      letter-spacing: 0.01em;
      cursor: pointer;
      white-space: nowrap;
      box-sizing: border-box;
      transition: background-color 0.15s ease, border-color 0.15s ease, filter 0.15s ease, transform 0.1s ease, opacity 0.15s ease, box-shadow 0.15s ease;
    }
    .tl-ip-btn:hover:not(:disabled) {
      background: rgba(128, 128, 128, 0.14);
      border-color: rgba(128, 128, 128, 0.24);
    }
    .tl-ip-btn:active:not(:disabled) {
      transform: scale(0.985);
    }
    .tl-ip-btn:focus-visible {
      outline: none;
      box-shadow: 0 0 0 2.5px rgba(10, 133, 163, 0.34);
    }
    .tl-ip-btn:disabled {
      opacity: 0.52;
      cursor: default;
    }
    .tl-ip-btn--block {
      width: 100%;
      min-height: 32px;
      padding: 7px 12px;
      border-radius: 8px;
      font-size: 12.5px;
    }
    .tl-ip-btn--compact {
      min-height: 29px;
      padding: 5px 8px;
      border-radius: 7px;
      font-size: 11.5px;
      gap: 4px;
    }
    .tl-ip-btn--primary {
      background: #0a85a3;
      border-color: rgba(0, 0, 0, 0.06);
      color: #ffffff;
      box-shadow: 0 1px 2px rgba(10, 133, 163, 0.2), inset 0 0.5px 0 rgba(255, 255, 255, 0.18);
    }
    .tl-ip-btn--primary:hover:not(:disabled) {
      background: #0a85a3;
      border-color: rgba(0, 0, 0, 0.08);
      filter: brightness(0.94);
    }
    .tl-ip-btn--primary:active:not(:disabled) {
      filter: brightness(0.89);
    }
    .tl-ip-btn--secondary {
      background: rgba(128, 128, 128, 0.085);
      border-color: rgba(128, 128, 128, 0.13);
      font-weight: 500;
    }
    .tl-ip-btn--secondary:hover:not(:disabled) {
      background: rgba(128, 128, 128, 0.145);
      border-color: rgba(128, 128, 128, 0.2);
    }
    .tl-ip-btn--danger {
      background: transparent;
      border-color: rgba(220, 38, 38, 0.3);
      color: #dc2626;
    }
    .tl-ip-btn--danger:hover:not(:disabled) {
      background: rgba(220, 38, 38, 0.08);
      border-color: rgba(220, 38, 38, 0.42);
    }
    .tl-ip-btn--danger-text {
      width: fit-content;
      min-height: 0;
      padding: 2px 2px;
      border: none;
      background: transparent;
      color: #dc2626;
      opacity: 0.72;
      font-size: 11px;
      font-weight: 400;
      border-radius: 4px;
    }
    .tl-ip-btn--danger-text:hover:not(:disabled) {
      background: transparent;
      border-color: transparent;
      opacity: 1;
      text-decoration: underline;
    }
    .tl-ip-btn--subtle {
      justify-content: flex-start;
      padding: 2px 0;
      border: none;
      background: transparent;
      color: #0a85a3;
      font-size: 11.5px;
      font-weight: 400;
      white-space: normal;
      text-align: left;
      border-radius: 4px;
    }
    .tl-ip-btn--subtle:hover:not(:disabled) {
      background: transparent;
      border-color: transparent;
      text-decoration: underline;
    }
    .tl-ip-btn-icon {
      width: 13.5px;
      height: 13.5px;
      flex: 0 0 13.5px;
      display: block;
      opacity: 0.9;
    }
    .tl-ip-caption {
      margin: 0;
      padding: 0 2px;
      font-size: 11px;
      line-height: 1.45;
      letter-spacing: 0.005em;
      opacity: 0.56;
    }
    .tl-ip-caption--center {
      text-align: center;
    }
    .tl-ip-lead {
      margin: 0;
      font-size: 11.5px;
      line-height: 1.5;
      opacity: 0.72;
    }
    .tl-ip-summary {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 8px 10px;
      border-radius: 9px;
      background: rgba(128, 128, 128, 0.055);
      border: 1px solid rgba(128, 128, 128, 0.11);
    }
    .tl-ip-summary-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .tl-ip-badge {
      display: inline-flex;
      align-items: center;
      padding: 1.5px 7px;
      border-radius: 999px;
      background: rgba(10, 133, 163, 0.12);
      color: #0a85a3;
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.01em;
      white-space: nowrap;
    }
    .tl-ip-progress {
      font-size: 11.5px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      opacity: 0.86;
      white-space: nowrap;
    }
    .tl-ip-meta {
      font-size: 11px;
      line-height: 1.4;
      font-variant-numeric: tabular-nums;
      opacity: 0.58;
    }
    .tl-ip-footer {
      display: flex;
      align-items: center;
      justify-content: flex-start;
      padding: 0 2px;
    }
    .tl-ip-account {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      border-radius: 8px;
      background: rgba(128, 128, 128, 0.045);
      border: 1px solid rgba(128, 128, 128, 0.1);
    }
    .tl-ip-account-profile {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .tl-ip-avatar {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      flex: 0 0 28px;
      border-radius: 999px;
      overflow: hidden;
      background: rgba(10, 133, 163, 0.14);
      color: #0a85a3;
      font-size: 12px;
      font-weight: 600;
      user-select: none;
    }
    .tl-ip-avatar-img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .tl-ip-account-identity {
      display: flex;
      flex-direction: column;
      min-width: 0;
      flex: 1 1 auto;
      gap: 1px;
    }
    .tl-ip-account-name {
      font-size: 12px;
      font-weight: 600;
      line-height: 1.25;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tl-ip-account-handle {
      font-size: 10.5px;
      line-height: 1.2;
      opacity: 0.56;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tl-ip-account-actions {
      display: flex;
      align-items: center;
      gap: 3px;
      flex: 0 0 auto;
    }
    .tl-ip-account-meta-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .tl-ip-tier {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }
    .tl-ip-tier--free {
      background: rgba(128, 128, 128, 0.15);
      color: inherit;
      opacity: 0.86;
    }
    .tl-ip-tier--plus {
      background: rgba(10, 133, 163, 0.13);
      color: #0a85a3;
    }
    .tl-ip-tier--pro {
      background: rgba(217, 119, 6, 0.15);
      color: #b45309;
    }
    .tl-ip-account-quota {
      font-size: 11px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      opacity: 0.72;
      white-space: nowrap;
    }
    .tl-ip-account-quota[data-tone="warn"] {
      color: #b45309;
      opacity: 0.95;
    }
    .tl-ip-account-quota[data-tone="low"] {
      color: #dc2626;
      opacity: 0.95;
    }
    .tl-ip-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: inherit;
      opacity: 0.52;
      cursor: pointer;
      transition: background-color 0.15s ease, opacity 0.15s ease;
    }
    .tl-ip-icon-btn:hover:not(:disabled) {
      background: rgba(128, 128, 128, 0.13);
      opacity: 0.9;
    }
    .tl-ip-icon-btn:disabled {
      opacity: 0.3;
      cursor: default;
    }
    .tl-ip-icon-btn .tl-ip-btn-icon {
      width: 12px;
      height: 12px;
      flex: 0 0 12px;
    }
    .tl-ip-upgrade-link {
      padding: 1px 0;
      border: none;
      background: transparent;
      color: #0a85a3;
      font-family: inherit;
      font-size: 11px;
      font-weight: 500;
      line-height: 1.2;
      white-space: nowrap;
      cursor: pointer;
    }
    .tl-ip-upgrade-link:hover {
      text-decoration: underline;
    }
    .tl-ip-quota-track {
      height: 3.5px;
      width: 100%;
      border-radius: 999px;
      background: rgba(128, 128, 128, 0.16);
      overflow: hidden;
    }
    .tl-ip-quota-bar {
      height: 100%;
      border-radius: 999px;
      background: #0a85a3;
      transition: width 0.25s ease;
    }
    .tl-ip-quota-bar[data-tone="warn"] {
      background: #d97706;
    }
    .tl-ip-quota-bar[data-tone="low"] {
      background: #dc2626;
    }
    @media (prefers-color-scheme: dark) {
      .tl-ip-divider {
        background: rgba(255, 255, 255, 0.1);
      }
      .tl-ip-btn--secondary {
        background: rgba(255, 255, 255, 0.09);
        border-color: rgba(255, 255, 255, 0.11);
      }
      .tl-ip-btn--secondary:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.14);
        border-color: rgba(255, 255, 255, 0.16);
      }
      .tl-ip-summary {
        background: rgba(255, 255, 255, 0.055);
        border-color: rgba(255, 255, 255, 0.09);
      }
      .tl-ip-account {
        background: rgba(255, 255, 255, 0.045);
        border-color: rgba(255, 255, 255, 0.08);
      }
      .tl-ip-tier--pro {
        color: #fbbf24;
      }
      .tl-ip-account-quota[data-tone="warn"] {
        color: #fbbf24;
      }
      .tl-ip-quota-track {
        background: rgba(255, 255, 255, 0.12);
      }
      .tl-ip-btn--primary {
        border-color: rgba(255, 255, 255, 0.08);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3), inset 0 0.5px 0 rgba(255, 255, 255, 0.18);
      }
    }
  `;
  (doc.head || doc.documentElement)?.appendChild(style);
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createLineIcon(doc: Document, name: PaneIconName): SVGSVGElement {
  const svg = createSvgEl(doc, "svg", {
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.35",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    class: "tl-ip-btn-icon",
  });

  if (name === "split") {
    svg.appendChild(
      createSvgEl(doc, "rect", { x: "2", y: "2.5", width: "12", height: "11", rx: "2" }),
    );
    svg.appendChild(createSvgEl(doc, "line", { x1: "8", y1: "2.5", x2: "8", y2: "13.5" }));
  } else if (name === "upload") {
    svg.appendChild(createSvgEl(doc, "path", { d: "M8 10V2.75" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M5.25 5.25 8 2.5l2.75 2.75" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M2.75 9.75v2a1.75 1.75 0 0 0 1.75 1.75h7a1.75 1.75 0 0 0 1.75-1.75v-2" }));
  } else if (name === "download") {
    svg.appendChild(createSvgEl(doc, "path", { d: "M8 2.75V10" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M5.25 7.5 8 10.25l2.75-2.75" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M2.75 10.25v1.5A1.75 1.75 0 0 0 4.5 13.5h7a1.75 1.75 0 0 0 1.75-1.75v-1.5" }));
  } else if (name === "external") {
    svg.appendChild(createSvgEl(doc, "path", { d: "M9.5 2.75h3.75V6.5" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M13.25 2.75 7.25 8.75" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M12.75 9.25v2.5a1.5 1.5 0 0 1-1.5 1.5h-7a1.5 1.5 0 0 1-1.5-1.5v-7a1.5 1.5 0 0 1 1.5-1.5h2.5" }));
  } else if (name === "refresh") {
    svg.appendChild(createSvgEl(doc, "path", { d: "M13.25 8a5.25 5.25 0 1 1-1.54-3.71L13.25 5.8" }));
    svg.appendChild(createSvgEl(doc, "path", { d: "M13.25 2.75V5.8h-3.05" }));
  }

  return svg;
}

const STATUS_DISPLAY: Record<string, string> = {
  unread: "未读",
  reading: "在读",
  intensive: "精读中",
  completed: "已读完",
};

type NormalizedTier = "free" | "plus" | "pro";

function normalizeTier(tier?: string): NormalizedTier {
  const normalized = (tier || "free").trim().toLowerCase();
  if (normalized === "pro") return "pro";
  if (normalized === "plus") return "plus";
  return "free";
}

function formatTierBadge(tier: NormalizedTier): string {
  if (tier === "pro") return "Pro";
  if (tier === "plus") return "Plus";
  return "Free";
}

function getQuotaDisplay(user: UserInfo): {
  label: string;
  percent: number | null;
  tone: "normal" | "warn" | "low";
} {
  if (user.credits_limit === null) {
    return { label: "不限量", percent: null, tone: "normal" };
  }
  if (typeof user.credits_limit !== "number" || !Number.isFinite(user.credits_limit)) {
    return { label: "额度 --", percent: null, tone: "normal" };
  }
  if (user.credits_limit <= 0) {
    return { label: "剩余 0%", percent: 0, tone: "low" };
  }
  const rawRemaining =
    typeof user.credits_remaining === "number" && Number.isFinite(user.credits_remaining)
      ? user.credits_remaining
      : Math.max(0, user.credits_limit - (Number(user.credits_used) || 0));
  const percent = Math.max(0, Math.min(100, Math.round((rawRemaining / user.credits_limit) * 100)));
  const tone = percent <= 5 ? "low" : percent <= 20 ? "warn" : "normal";
  return { label: `剩余 ${percent}%`, percent, tone };
}

function resolveAvatarUrl(rawUrl: string | null | undefined, serverOrigin: string): string | null {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return null;
  try {
    const resolved = new URL(trimmed, serverOrigin);
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function getAccountIdentity(user: UserInfo): {
  displayName: string;
  secondaryHandle: string | null;
  initial: string;
} {
  const displayName =
    (user.display_name || "").trim() ||
    (user.username || "").trim() ||
    (user.github_login || "").trim() ||
    "ThinkLens 用户";
  const rawHandle = (user.username || user.github_login || "").trim();
  const secondaryHandle =
    rawHandle && rawHandle.toLowerCase() !== displayName.toLowerCase()
      ? `@${rawHandle.replace(/^@+/, "")}`
      : null;
  const initial = Array.from(displayName)[0]?.toUpperCase() || "T";
  return { displayName, secondaryHandle, initial };
}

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

function formatDateTime(iso?: string): string {
  if (!iso) return "尚未拉取";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getActiveReaderForItem(item: Zotero.Item): { reader: any; attachment: Zotero.Item } | null {
  try {
    const win = Zotero.getMainWindow() as any;
    const selectedTabID = win?.Zotero_Tabs?.selectedID;
    const readerAPI = (Zotero as any).Reader;
    if (!readerAPI) return null;

    const reader = selectedTabID
      ? readerAPI.getByTabID?.(selectedTabID)
      : readerAPI._readers?.find((r: any) => r?.itemID === item.id);
    if (!reader) return null;

    const att = reader.itemID ? Zotero.Items.get(reader.itemID) : item.isAttachment() ? item : null;
    if (!att || !att.isAttachment()) return null;
    return { reader, attachment: att };
  } catch {
    return null;
  }
}

export async function openPdfInZoteroReader(item: Zotero.Item): Promise<boolean> {
  try {
    const resolved = await resolvePdfTargetForItem(item, { interactive: true });
    if (!resolved.attachment || resolved.missingReason === "linked_missing") return false;
    const readerAPI = (Zotero as any).Reader;
    if (readerAPI && typeof readerAPI.open === "function") {
      const openedReader = await readerAPI.open(resolved.attachment.id);
      const reader =
        openedReader ||
        readerAPI._readers?.find((r: any) => r?.itemID === resolved.attachment?.id);
      if (reader) {
        try {
          if (typeof reader._waitForReader === "function") {
            await reader._waitForReader();
          }
          if (reader._initPromise) {
            await reader._initPromise;
          }
        } catch {
          // Ignore wait error; split view will retry PDF.js attachment
        }
        readerSplitView.open(reader);
      }
      return true;
    }
  } catch (err) {
    logger.warn("Failed to open attachment in Zotero Reader", err);
  }
  return false;
}

type PanelContext = {
  doc: Document;
  body: HTMLElement;
  item: Zotero.Item;
  tabType: "reader" | "library";
};

function formatPairingHint(userCode?: string): string {
  return userCode
    ? `正在等待浏览器完成授权（配对码：${userCode}），授权成功后将自动更新。`
    : "正在等待浏览器完成授权，授权成功后将自动更新。";
}

export class ItemPaneSectionController {
  private registeredPaneID: string | false = false;
  private hooks: SendHooks = {};
  private panelContexts = new Map<HTMLElement, PanelContext>();
  private lastReaderContext: PanelContext | null = null;
  private readerPanelCleanups = new WeakMap<HTMLElement, () => void>();

  setHooks(hooks: SendHooks): void {
    this.hooks = hooks;
  }

  private runPanelCleanup(body?: HTMLElement): void {
    if (!body) return;
    const fn = this.readerPanelCleanups.get(body);
    if (fn) {
      this.readerPanelCleanups.delete(body);
      fn();
    }
  }

  private pruneDisconnectedContexts(): void {
    for (const [body] of this.panelContexts) {
      if (!body.isConnected) {
        this.runPanelCleanup(body);
        this.panelContexts.delete(body);
      }
    }
    if (this.lastReaderContext && !this.lastReaderContext.body.isConnected) {
      this.runPanelCleanup(this.lastReaderContext.body);
      this.lastReaderContext = null;
    }
  }

  private removeContext(body?: HTMLElement): void {
    if (!body) return;
    this.runPanelCleanup(body);
    this.panelContexts.delete(body);
    if (this.lastReaderContext?.body === body) {
      this.lastReaderContext = null;
    }
  }

  register(): void {
    if (this.registeredPaneID) return;
    const manager = (Zotero as any).ItemPaneManager;
    if (!manager || typeof manager.registerSection !== "function") {
      logger.warn("Zotero.ItemPaneManager.registerSection unavailable");
      return;
    }

    try {
      const paneID = manager.registerSection({
        paneID: "thinklens-item-pane-section",
        pluginID: ADDON_ID,
        header: {
          l10nID: "thinklens-pane-header",
          l10nArgs: "{}",
          icon: HEADER_ICON_LIGHT,
          darkIcon: HEADER_ICON_DARK,
        },
        sidenav: {
          l10nID: "thinklens-pane-sidenav",
          l10nArgs: "{}",
          icon: SIDENAV_ICON_LIGHT,
          darkIcon: SIDENAV_ICON_DARK,
        },
        onItemChange: ({ item, body, setEnabled }: any) => {
          const enabled = Boolean(item && (item.isRegularItem() || item.isAttachment()));
          setEnabled(enabled);
          if (!enabled) {
            this.removeContext(body);
          }
        },
        onDestroy: ({ body }: { body?: HTMLElement }) => {
          this.removeContext(body);
        },
        onRender: ({
          doc,
          body,
          item,
          tabType,
        }: {
          doc: Document;
          body: HTMLElement;
          item: Zotero.Item;
          tabType?: string;
        }) => {
          this.pruneDisconnectedContexts();
          const normalizedTabType: "reader" | "library" =
            tabType === "reader" ? "reader" : "library";
          const ctx: PanelContext = { doc, body, item, tabType: normalizedTabType };
          this.panelContexts.set(body, ctx);
          if (normalizedTabType === "reader") {
            this.lastReaderContext = ctx;
            this.renderReaderBilingualPanel(doc, body, item);
          } else {
            this.runPanelCleanup(body);
            this.renderLibraryPanel(doc, body, item);
          }
        },
      });
      this.registeredPaneID = paneID || false;
    } catch (err) {
      logger.error("Failed to register ThinkLens ItemPane section", err);
    }
  }

  refreshActivePanels(): void {
    this.pruneDisconnectedContexts();
    for (const ctx of Array.from(this.panelContexts.values())) {
      try {
        if (ctx.tabType === "reader") {
          this.renderReaderBilingualPanel(ctx.doc, ctx.body, ctx.item);
        } else {
          this.renderLibraryPanel(ctx.doc, ctx.body, ctx.item);
        }
      } catch {
        // Ignore if tab/window was closed or item became unavailable
      }
    }
  }

  refreshActiveReaderPanel(): void {
    this.pruneDisconnectedContexts();
    if (!this.lastReaderContext) return;
    const { doc, body, item } = this.lastReaderContext;
    try {
      this.renderReaderBilingualPanel(doc, body, item);
    } catch {
      // Ignore if tab was closed
    }
  }

  private makeBtn(
    doc: Document,
    label: string,
    onClick: () => void,
    variant: PaneBtnVariant = "default",
    options?: { block?: boolean; compact?: boolean; icon?: PaneIconName; title?: string },
  ): HTMLButtonElement {
    ensureItemPaneStyles(doc);
    const btn = doc.createElement("button");
    btn.type = "button";
    const classes = ["tl-ip-btn"];
    if (variant === "primary") classes.push("tl-ip-btn--primary");
    else if (variant === "danger") classes.push("tl-ip-btn--danger");
    else if (variant === "danger-text") classes.push("tl-ip-btn--danger-text");
    else if (variant === "subtle") classes.push("tl-ip-btn--subtle");
    else classes.push("tl-ip-btn--secondary");

    if (options?.block) classes.push("tl-ip-btn--block");
    if (options?.compact) classes.push("tl-ip-btn--compact");
    btn.className = classes.join(" ");
    if (options?.title) btn.title = options.title;

    if (options?.icon) {
      btn.appendChild(createLineIcon(doc, options.icon));
    }
    const labelSpan = doc.createElement("span");
    labelSpan.textContent = label;
    btn.appendChild(labelSpan);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  /**
   * Companion & fallback UI inside Zotero's right-hand Item Pane when viewing a PDF:
   * Offers one-click entry into the 1:1 Reader Split View, plus stateless per-page translation
   * with clear reading/preview page separation and no nested scrollbars.
   */
  private renderReaderBilingualPanel(doc: Document, body: HTMLElement, item: Zotero.Item): void {
    this.runPanelCleanup(body);
    ensureItemPaneStyles(doc);
    body.textContent = "";
    const container = doc.createElement("div");
    container.className = "tl-ip-root tl-ip-root--reader";

    const authSnap = authService.getSnapshot();
    const user = authSnap.connected ? authSnap.user : null;
    const hint = doc.createElement("div");
    if (!user) {
      hint.textContent = authSnap.pairing.active
        ? formatPairingHint(authSnap.pairing.userCode)
        : trialHint();
      hint.style.opacity = "0.8";
      container.appendChild(hint);

      const row = doc.createElement("div");
      row.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
      if (authSnap.pairing.active) {
        const waitingBtn = this.makeBtn(doc, "等待浏览器授权…", () => {}, "primary");
        waitingBtn.disabled = true;
        row.appendChild(waitingBtn);
        row.appendChild(this.makeBtn(doc, "取消等待", () => authService.cancelPairing()));
      } else {
        row.appendChild(this.makeBtn(doc, "注册 / 登录 ThinkLens", () => this.hooks.onReconnect?.(), "primary"));
      }
      row.appendChild(this.makeBtn(doc, "打开设置", () => this.hooks.onOpenSettings?.()));
      container.appendChild(row);
    }

    const active = getActiveReaderForItem(item);
    if (!active) {
      const hint = doc.createElement("div");
      hint.textContent = "正在等待 PDF 阅读器加载当前页…";
      hint.style.opacity = "0.75";
      container.appendChild(hint);
      body.appendChild(container);
      return;
    }

    // One-click 1:1 side-by-side split view launcher
    const splitBanner = doc.createElement("div");
    splitBanner.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:7px;background:rgba(10,133,163,0.08);border:1px solid rgba(10,133,163,0.24);";
    const splitHint = doc.createElement("span");
    splitHint.textContent = "推荐：与左侧原文等高 1:1 分屏对照";
    splitHint.style.cssText = "font-size:11.5px;opacity:0.88;";
    const splitBtn = this.makeBtn(
      doc,
      "打开 1:1 分屏对照",
      () => {
        readerSplitView.open(active.reader);
      },
      "primary",
    );
    splitBanner.append(splitHint, splitBtn);
    container.appendChild(splitBanner);

    let currentMode: TranslationViewMode = config.getTranslationViewMode();
    let currentStyle: TranslationStyle = config.getTranslationStyle();
    let currentLang: string = config.getTranslationTargetLanguage();
    let readingPage = getActiveReaderCurrentPage(active.reader);
    let renderedPage: number | null = null;
    let requestSeq = 0;
    let activeAbort: AbortController | null = null;
    let activeProgress: TranslationProgressViewHandle | null = null;

    const stopActiveTranslation = () => {
      if (activeProgress) {
        activeProgress.dispose();
        activeProgress = null;
      }
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
    };
    this.readerPanelCleanups.set(body, stopActiveTranslation);

    // Controls bar
    const controlsRow = doc.createElement("div");
    controlsRow.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center;";

    const modeSelect = doc.createElement("select");
    modeSelect.style.cssText =
      "padding:3px 6px;border-radius:5px;border:1px solid rgba(128,128,128,0.35);background:transparent;color:inherit;font-size:11.5px;";
    for (const opt of [
      { value: "layout", label: "原版式对照" },
      { value: "text", label: "清爽文本" },
    ]) {
      const o = doc.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      modeSelect.appendChild(o);
    }
    modeSelect.value = currentMode;

    const styleSelect = doc.createElement("select");
    styleSelect.style.cssText = modeSelect.style.cssText;
    for (const opt of STYLE_OPTIONS) {
      const o = doc.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      styleSelect.appendChild(o);
    }
    styleSelect.value = currentStyle;

    const langSelect = doc.createElement("select");
    langSelect.style.cssText = modeSelect.style.cssText;
    for (const opt of LANG_OPTIONS) {
      const o = doc.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      langSelect.appendChild(o);
    }
    langSelect.value = currentLang;

    controlsRow.appendChild(modeSelect);
    controlsRow.appendChild(styleSelect);
    controlsRow.appendChild(langSelect);
    container.appendChild(controlsRow);

    // Page & action row
    const actionRow = doc.createElement("div");
    actionRow.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;";

    const pageBadge = doc.createElement("span");
    pageBadge.style.cssText =
      "padding:2px 8px;border-radius:999px;background:rgba(10,133,163,0.12);color:#0a85a3;font-size:11.5px;font-weight:600;";

    const updatePageBadge = () => {
      if (renderedPage !== null && renderedPage !== readingPage) {
        pageBadge.textContent = `当前第 ${readingPage} 页（下方为第 ${renderedPage} 页）`;
      } else {
        pageBadge.textContent = `第 ${readingPage} 页`;
      }
    };
    updatePageBadge();

    const btnGroup = doc.createElement("div");
    btnGroup.style.cssText = "display:flex;gap:6px;align-items:center;";

    const statusLine = doc.createElement("div");
    statusLine.style.cssText = "font-size:11.5px;opacity:0.78;";

    // Avoid fixed max-height nested scrolling inside the already-scrollable Zotero sidebar
    const outputBox = doc.createElement("div");
    outputBox.style.cssText =
      "border:1px solid rgba(128,128,128,0.22);border-radius:8px;padding:8px;min-height:100px;background:var(--material-background,transparent);";

    const renderLoadingBox = (
      targetPage: number,
      mode: TranslationViewMode,
      onCancel: () => void,
      onSwitchToText: () => void,
    ): TranslationProgressViewHandle => {
      renderedPage = null;
      updatePageBadge();
      outputBox.textContent = "";
      const progressView = createTranslationProgressView({
        doc,
        win: doc.defaultView,
        pageNumber: targetPage,
        mode,
        compact: true,
        onCompactStatus: (compactText) => {
          statusLine.textContent = compactText;
        },
        onCancel,
        onSwitchToText: mode === "layout" ? onSwitchToText : undefined,
      });
      activeProgress = progressView;
      outputBox.appendChild(progressView.element);
      return progressView;
    };

    const renderErrorBox = (targetPage: number, message: string) => {
      renderedPage = null;
      updatePageBadge();
      outputBox.textContent = "";
      const wrap = doc.createElement("div");
      wrap.style.cssText =
        "padding:16px 10px;text-align:center;display:flex;flex-direction:column;gap:8px;align-items:center;";
      const errText = doc.createElement("div");
      errText.style.color = "#dc2626";
      errText.textContent = message;
      wrap.append(
        errText,
        this.makeBtn(doc, `重试翻译第 ${targetPage} 页`, () => void runTranslate(false), "primary"),
      );
      outputBox.appendChild(wrap);
    };

    const renderTranslationEntry = (entry: CachedPageTranslation, badgeText: string) => {
      renderedPage = entry.pageNumber;
      updatePageBadge();
      statusLine.textContent = badgeText;
      outputBox.textContent = "";

      if (entry.hasLayout && entry.imageDataUrl) {
        const img = doc.createElement("img");
        img.src = entry.imageDataUrl;
        img.alt = `第 ${entry.pageNumber} 页版式译文`;
        img.style.cssText = "width:100%;height:auto;display:block;border-radius:4px;";
        outputBox.appendChild(img);
        return;
      }

      const htmlWrap = doc.createElement("div");
      htmlWrap.style.cssText = "font-size:12.5px;line-height:1.7;word-break:break-word;";
      // Sanitize via strict allowlist before rendering into DOM
      const safeHtml = sanitizeHtmlForZoteroNote(entry.html || "");
      const parser = new DOMParser();
      const parsed = parser.parseFromString(`<div>${safeHtml}</div>`, "text/html");
      const rootNode = parsed.body.firstElementChild;
      if (rootNode) {
        for (const child of rootNode.childNodes) {
          if (child) htmlWrap.appendChild(doc.importNode(child, true));
        }
      }
      outputBox.appendChild(htmlWrap);
    };

    const loadCachedForCurrentPage = async () => {
      stopActiveTranslation();
      translateBtn.disabled = false;
      refreshBtn.disabled = false;
      readingPage = getActiveReaderCurrentPage(active.reader);
      const mySeq = ++requestSeq;
      updatePageBadge();
      const cached = await getCachedTranslationForPage({
        attachment: active.attachment,
        pageNumber: readingPage,
        mode: currentMode,
        targetLanguage: currentLang,
        style: currentStyle,
      });
      if (mySeq !== requestSeq) return;
      if (cached) {
        renderTranslationEntry(
          cached,
          `已命中本地缓存（第 ${readingPage} 页 · 0 请求）`,
        );
      } else {
        renderedPage = null;
        updatePageBadge();
        statusLine.textContent = `第 ${readingPage} 页尚未翻译，点击「翻译当前页」发送本页 PDF 或文字及文件指纹。`;
        outputBox.textContent = "";
      }
    };

    const runTranslate = async (forceRefresh: boolean) => {
      if (!authService.getSnapshot().connected && !trialRemaining()) {
        hint.textContent = trialHint();
        this.hooks.onReconnect?.();
        return;
      }
      stopActiveTranslation();
      const targetPage = getActiveReaderCurrentPage(active.reader);
      readingPage = targetPage;
      const mySeq = ++requestSeq;
      const requestMode = currentMode;
      const controller = createAbortController();
      activeAbort = controller;
      translateBtn.disabled = true;
      refreshBtn.disabled = true;
      let progressView: TranslationProgressViewHandle;
      try {
        progressView = renderLoadingBox(
          targetPage,
          requestMode,
          () => {
            controller.abort();
          },
          () => {
            controller.abort();
            currentMode = "text";
            config.setTranslationViewMode("text");
            modeSelect.value = "text";
            void runTranslate(false);
          },
        );
      } catch (err: any) {
        logger.error("Failed to render sidebar translation loading view", err);
        activeAbort = null;
        translateBtn.disabled = false;
        refreshBtn.disabled = false;
        statusLine.textContent = `第 ${targetPage} 页翻译启动失败`;
        renderErrorBox(targetPage, err?.message || "启动翻译界面失败，请重试。");
        return;
      }

      try {
        const res = await translateReaderPageStateless({
          attachment: active.attachment,
          reader: active.reader,
          pageNumber: targetPage,
          mode: requestMode,
          targetLanguage: currentLang,
          style: currentStyle,
          forceRefresh,
          signal: controller.signal,
          onProgress: (evt) => {
            if (mySeq !== requestSeq) return;
            progressView.update(evt);
          },
        });
        if (mySeq !== requestSeq) return;
        const label = res.fromLocalCache
          ? `已命中本地缓存（第 ${targetPage} 页）`
          : res.fellBackToText && res.fallbackNotice
            ? `${res.fallbackNotice}（已缓存至本地）`
            : `第 ${targetPage} 页翻译完成（已缓存至本机）`;
        renderTranslationEntry(res.entry, label);
      } catch (err: any) {
        if (mySeq !== requestSeq) return;
        if (err instanceof CancelledError || controller.signal.aborted) {
          statusLine.textContent = `已取消第 ${targetPage} 页翻译`;
          outputBox.textContent = "";
          const wrap = doc.createElement("div");
          wrap.style.cssText =
            "padding:16px 10px;text-align:center;opacity:0.8;display:flex;flex-direction:column;gap:8px;align-items:center;";
          const msg = doc.createElement("div");
          msg.textContent = `已取消第 ${targetPage} 页翻译`;
          wrap.append(
            msg,
            this.makeBtn(doc, `重新翻译第 ${targetPage} 页`, () => void runTranslate(false), "primary"),
          );
          outputBox.appendChild(wrap);
          return;
        }
        const errMsg = err?.message || "翻译失败，请稍后重试。";
        statusLine.textContent = `第 ${targetPage} 页翻译失败`;
        renderErrorBox(targetPage, errMsg);
      } finally {
        if (mySeq === requestSeq) {
          progressView.dispose();
          if (activeProgress === progressView) activeProgress = null;
          if (activeAbort === controller) activeAbort = null;
          if (!user && !authSnap.pairing.active) {
            hint.textContent = trialHint();
            if (!trialRemaining()) translateBtn.textContent = "注册 / 登录后继续翻译";
          }
          translateBtn.disabled = false;
          refreshBtn.disabled = false;
        }
      }
    };

    const translateBtn = this.makeBtn(doc, !user && !trialRemaining() ? "注册 / 登录后继续翻译" : "翻译当前页", () => void runTranslate(false), "primary");
    const refreshBtn = this.makeBtn(doc, "重译", () => void runTranslate(true));

    btnGroup.appendChild(translateBtn);
    btnGroup.appendChild(refreshBtn);
    actionRow.appendChild(pageBadge);
    actionRow.appendChild(btnGroup);
    container.appendChild(actionRow);
    container.appendChild(statusLine);
    container.appendChild(outputBox);

    modeSelect.addEventListener("change", () => {
      currentMode = modeSelect.value === "text" ? "text" : "layout";
      config.setTranslationViewMode(currentMode);
      void loadCachedForCurrentPage();
    });
    styleSelect.addEventListener("change", () => {
      currentStyle = styleSelect.value as TranslationStyle;
      config.setTranslationStyle(currentStyle);
      void loadCachedForCurrentPage();
    });
    langSelect.addEventListener("change", () => {
      currentLang = langSelect.value;
      config.setTranslationTargetLanguage(currentLang);
      void loadCachedForCurrentPage();
    });

    // Subtle opt-in footer for ThinkLens Web (respects defaultOpenView -> /reader by default)
    const footer = doc.createElement("div");
    footer.style.cssText =
      "padding-top:4px;border-top:1px dashed rgba(128,128,128,0.22);display:flex;flex-direction:column;gap:4px;";
    footer.appendChild(
      this.makeBtn(
        doc,
        "需批注、记笔记或导出？发送到网页端精读 →",
        () => void sendItemsToThinkLens([item], config.getDefaultOpenView(), this.hooks),
        "subtle",
        {
          title:
            "单篇发送至 ThinkLens 网页端：解锁原文/译文划线批注、记笔记、导出笔记/译文、AI 对话与知识卡片（已翻译不重复扣额度）",
        },
      ),
    );
    container.appendChild(footer);
    body.appendChild(container);

    void loadCachedForCurrentPage();
  }

  private buildAccountSummaryBar(doc: Document, user: UserInfo, serverOrigin: string): HTMLElement {
    const tier = normalizeTier(user.subscription_tier);
    const quota = getQuotaDisplay(user);
    const identity = getAccountIdentity(user);
    const avatarUrl = resolveAvatarUrl(user.avatar_url, serverOrigin);

    const card = doc.createElement("div");
    card.className = "tl-ip-account";

    const profileRow = doc.createElement("div");
    profileRow.className = "tl-ip-account-profile";

    const avatar = doc.createElement("div");
    avatar.className = "tl-ip-avatar";
    const initialSpan = doc.createElement("span");
    initialSpan.textContent = identity.initial;
    avatar.appendChild(initialSpan);
    if (avatarUrl) {
      const img = doc.createElement("img");
      img.className = "tl-ip-avatar-img";
      img.alt = identity.displayName;
      img.setAttribute("referrerpolicy", "no-referrer");
      img.style.display = "none";
      img.addEventListener("load", () => {
        img.style.display = "block";
      });
      img.addEventListener("error", () => {
        img.remove();
      });
      img.src = avatarUrl;
      avatar.appendChild(img);
    }

    const identityCol = doc.createElement("div");
    identityCol.className = "tl-ip-account-identity";
    const nameEl = doc.createElement("div");
    nameEl.className = "tl-ip-account-name";
    nameEl.textContent = identity.displayName;
    nameEl.title = identity.secondaryHandle
      ? `${identity.displayName} (${identity.secondaryHandle})`
      : identity.displayName;
    identityCol.appendChild(nameEl);
    if (identity.secondaryHandle) {
      const handleEl = doc.createElement("div");
      handleEl.className = "tl-ip-account-handle";
      handleEl.textContent = identity.secondaryHandle;
      handleEl.title = identity.secondaryHandle;
      identityCol.appendChild(handleEl);
    }

    const actions = doc.createElement("div");
    actions.className = "tl-ip-account-actions";

    const tierBadge = doc.createElement("span");
    tierBadge.className = `tl-ip-tier tl-ip-tier--${tier}`;
    tierBadge.textContent = formatTierBadge(tier);

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "tl-ip-icon-btn";
    refreshBtn.title = "刷新会员与额度";
    refreshBtn.setAttribute("aria-label", "刷新会员与额度");
    refreshBtn.appendChild(createLineIcon(doc, "refresh"));
    refreshBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      refreshBtn.disabled = true;
      void authService
        .refreshUserStatus()
        .catch((err) => {
          logger.debug("Manual account status refresh failed", err);
        })
        .finally(() => {
          refreshBtn.disabled = false;
        });
    });

    actions.append(tierBadge, refreshBtn);
    profileRow.append(avatar, identityCol, actions);
    card.appendChild(profileRow);

    const metaRow = doc.createElement("div");
    metaRow.className = "tl-ip-account-meta-row";

    const quotaText = doc.createElement("span");
    quotaText.className = "tl-ip-account-quota";
    quotaText.textContent = quota.label;
    if (quota.tone !== "normal") {
      quotaText.setAttribute("data-tone", quota.tone);
    }
    metaRow.appendChild(quotaText);

    if (tier === "free") {
      const upgradeBtn = doc.createElement("button");
      upgradeBtn.type = "button";
      upgradeBtn.className = "tl-ip-upgrade-link";
      upgradeBtn.textContent = "升级订阅 →";
      upgradeBtn.title = "前往 ThinkLens 网页端查看或升级订阅";
      upgradeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openExternalUrl(config.getWebUrl("/projects", user.id));
      });
      metaRow.appendChild(upgradeBtn);
    }

    card.appendChild(metaRow);

    if (quota.percent !== null) {
      const track = doc.createElement("div");
      track.className = "tl-ip-quota-track";
      const bar = doc.createElement("div");
      bar.className = "tl-ip-quota-bar";
      bar.style.width = `${quota.percent}%`;
      if (quota.tone !== "normal") {
        bar.setAttribute("data-tone", quota.tone);
      }
      track.appendChild(bar);
      card.appendChild(track);
    }

    return card;
  }

  /**
   * Library item pane: emphasizes local Zotero bilingual reading first, with optional
   * single-paper opt-in upload to ThinkLens Web & note pull-back.
   */
  private renderLibraryPanel(doc: Document, body: HTMLElement, item: Zotero.Item): void {
    ensureItemPaneStyles(doc);
    body.textContent = "";
    const container = doc.createElement("div");
    container.className = "tl-ip-root";

    const authSnap = authService.getSnapshot();
    const serverOrigin = authSnap.serverOrigin;
    const user = authSnap.connected ? authSnap.user : null;
    const targetItem =
      item.isAttachment() && item.parentID ? Zotero.Items.get(item.parentID) || item : item;
    const record = user
      ? syncIndexStore.getForItem(serverOrigin, user.id, targetItem.libraryID, targetItem.key)
      : null;

    if (!user) {
      const hint = doc.createElement("p");
      hint.className = "tl-ip-lead";
      hint.textContent = authSnap.pairing.active
        ? formatPairingHint(authSnap.pairing.userCode)
        : trialHint();
      container.appendChild(hint);

      const actionGroup = doc.createElement("div");
      actionGroup.className = "tl-ip-group";
      if (authSnap.pairing.active) {
        const waitingBtn = this.makeBtn(doc, "等待浏览器授权…", () => {}, "primary", {
          block: true,
        });
        waitingBtn.disabled = true;
        actionGroup.appendChild(waitingBtn);
        actionGroup.appendChild(
          this.makeBtn(doc, "取消等待", () => authService.cancelPairing(), "default", {
            block: true,
            compact: true,
          }),
        );
      } else {
        if (trialRemaining()) {
          actionGroup.appendChild(this.makeBtn(doc, "开始免费试译", () => void openPdfInZoteroReader(item),
            "primary", { block: true, icon: "split" }));
        }
        actionGroup.appendChild(
          this.makeBtn(doc, "连接 ThinkLens", () => this.hooks.onReconnect?.(), trialRemaining() ? "default" : "primary", {
            block: true,
          }),
        );
      }
      actionGroup.appendChild(
        this.makeBtn(doc, "打开设置", () => this.hooks.onOpenSettings?.(), "default", {
          block: true,
          compact: true,
        }),
      );
      container.appendChild(actionGroup);
      body.appendChild(container);
      return;
    }

    // Primary local reading action (zero server PDF storage)
    const primaryGroup = doc.createElement("div");
    primaryGroup.className = "tl-ip-group";
    primaryGroup.appendChild(
      this.makeBtn(
        doc,
        "开始对照翻译",
        () => void openPdfInZoteroReader(item),
        "primary",
        {
          block: true,
          icon: "split",
          title: "在 Zotero 阅读器内打开 1:1 双语分屏对照，不上传整篇 PDF",
        },
      ),
    );
    const localCaption = doc.createElement("p");
    localCaption.className = "tl-ip-caption tl-ip-caption--center";
    localCaption.textContent = "按页联网翻译 · 译文缓存在本机";
    primaryGroup.appendChild(localCaption);
    container.appendChild(primaryGroup);

    const divider = doc.createElement("hr");
    divider.className = "tl-ip-divider";
    container.appendChild(divider);

    if (!record) {
      const cloudGroup = doc.createElement("div");
      cloudGroup.className = "tl-ip-group";
      cloudGroup.appendChild(
        this.makeBtn(
          doc,
          "发送到 ThinkLens 网页端",
          () => void sendItemsToThinkLens([item], config.getDefaultOpenView(), this.hooks),
          "default",
          {
            block: true,
            icon: "upload",
            title:
              "单篇发送至 ThinkLens 网页端：解锁原文/译文划线批注、记笔记、导出笔记/译文、AI 对话与知识卡片（已翻译不重复扣额度）",
          },
        ),
      );
      const hint = doc.createElement("p");
      hint.className = "tl-ip-caption tl-ip-caption--center";
      hint.textContent = "尚未上传 · 解锁批注、记笔记、导出与 AI 对话";
      cloudGroup.appendChild(hint);
      container.appendChild(cloudGroup);
      const accountDivider = doc.createElement("hr");
      accountDivider.className = "tl-ip-divider";
      container.appendChild(accountDivider);
      container.appendChild(this.buildAccountSummaryBar(doc, user, serverOrigin));
      body.appendChild(container);
      void authService.refreshUserStatusIfStale().catch((err) => {
        logger.debug("Background stale quota refresh failed", err);
      });
      return;
    }

    // Linked ThinkLens Web project summary card
    const summaryCard = doc.createElement("div");
    summaryCard.className = "tl-ip-summary";

    const summaryTop = doc.createElement("div");
    summaryTop.className = "tl-ip-summary-top";

    const statusBadge = doc.createElement("span");
    statusBadge.className = "tl-ip-badge";
    statusBadge.textContent = STATUS_DISPLAY[record.readingStatus || "unread"] || "已关联网页端";

    const pageProgress = doc.createElement("span");
    pageProgress.className = "tl-ip-progress";
    pageProgress.textContent = record.pageCount
      ? `第 ${record.lastReadPage || 1} / ${record.pageCount} 页`
      : `第 ${record.lastReadPage || 1} 页`;

    summaryTop.append(statusBadge, pageProgress);

    const statsLine = doc.createElement("div");
    statsLine.className = "tl-ip-meta";
    statsLine.textContent = `${record.knowledgePageCount || 0} 张卡片 · ${record.annotationCount || 0} 条批注`;

    const pullLine = doc.createElement("div");
    pullLine.className = "tl-ip-meta";
    pullLine.textContent = `上次拉取：${formatDateTime(record.lastPulledAt)}`;

    summaryCard.append(summaryTop, statsLine, pullLine);
    container.appendChild(summaryCard);

    const cloudActions = doc.createElement("div");
    cloudActions.className = "tl-ip-group";

    cloudActions.appendChild(
      this.makeBtn(
        doc,
        "网页阅读器",
        () => openExternalUrl(config.getWebUrl(`/reader/${record.projectId}`, user.id)),
        "default",
        { block: true, compact: true, icon: "external", title: "打开 ThinkLens 网页阅读器" },
      ),
    );

    cloudActions.appendChild(
      this.makeBtn(
        doc,
        "拉取知识卡片与批注",
        () => void pullNotesForItems([targetItem], this.hooks),
        "default",
        { block: true, compact: true, icon: "download" },
      ),
    );
    container.appendChild(cloudActions);

    const footer = doc.createElement("div");
    footer.className = "tl-ip-footer";
    footer.appendChild(
      this.makeBtn(
        doc,
        "解除云端关联",
        () => {
          const ok = promptConfirm(
            "解除 ThinkLens 关联",
            "仅解除本地 Zotero 条目与 ThinkLens 云端项目的绑定关系，不会删除云端论文与本地笔记。确认解除？",
          );
          if (!ok) return;
          void syncApi
            .unlinkBinding({
              zoteroLibraryKey: record.libraryKey,
              zoteroItemKey: record.itemKey,
              zoteroAttachmentKey: record.attachmentKey,
            })
            .catch((err) => logger.warn("Remote unlinkBinding failed", err));
          syncIndexStore.removeAllForItem(serverOrigin, user.id, targetItem.libraryID, targetItem.key);
          this.hooks.onIndexChanged?.([targetItem.id]);
          this.renderLibraryPanel(doc, body, item);
        },
        "danger-text",
      ),
    );
    container.appendChild(footer);
    const accountDivider = doc.createElement("hr");
    accountDivider.className = "tl-ip-divider";
    container.appendChild(accountDivider);
    container.appendChild(this.buildAccountSummaryBar(doc, user, serverOrigin));
    body.appendChild(container);
    void authService.refreshUserStatusIfStale().catch((err) => {
      logger.debug("Background stale quota refresh failed", err);
    });
  }

  unregister(): void {
    try {
      for (const win of Zotero.getMainWindows()) {
        win.document?.getElementById(PANE_STYLE_ID)?.remove();
      }
    } catch {
      // Ignore
    }
    if (!this.registeredPaneID) return;
    try {
      const manager = (Zotero as any).ItemPaneManager;
      if (manager && typeof manager.unregisterSection === "function") {
        manager.unregisterSection(this.registeredPaneID);
      }
    } catch (err) {
      logger.warn("Failed to unregister ThinkLens ItemPane section", err);
    } finally {
      this.registeredPaneID = false;
      this.panelContexts.clear();
      this.lastReaderContext = null;
    }
  }
}

export const itemPaneSection = new ItemPaneSectionController();
