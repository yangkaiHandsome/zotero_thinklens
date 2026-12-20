import { authApi } from "../api/authApi";
import type { TranslationProgressEvent } from "../sync/translateService";
import type { TranslationViewMode } from "../types";
import { createAbortController } from "../utils/abort";
import { AuthError, CancelledError, NetworkError, ThinkLensError } from "../utils/errors";

const PROGRESS_STYLE_ID = "thinklens-translation-progress-style";
const AUTO_PROBE_AFTER_SEC = 20;

export type ConnectionProbeState =
  | { kind: "idle" }
  | { kind: "probing" }
  | { kind: "offline" }
  | { kind: "online"; latencyMs: number }
  | { kind: "auth-invalid" }
  | { kind: "unreachable" }
  | { kind: "service-error"; message: string };

export interface FormattedProgressCopy {
  title: string;
  detail: string;
  compact: string;
  progressPercent: number | null;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatElapsedSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}m${String(s).padStart(2, "0")}s`;
}

function formatProbeCompact(probe: ConnectionProbeState): string {
  if (probe.kind === "online") return "服务在线";
  if (probe.kind === "offline") return "网络已断开";
  if (probe.kind === "unreachable") return "服务不可达";
  if (probe.kind === "auth-invalid") return "登录态失效";
  if (probe.kind === "service-error") return "服务异常";
  return "";
}

export function formatProgressCopy(params: {
  event: TranslationProgressEvent;
  waitingServerSec: number;
  elapsedSec: number;
  probe: ConnectionProbeState;
}): FormattedProgressCopy {
  const { event, waitingServerSec, elapsedSec, probe } = params;
  const page = event.pageNumber;
  const elapsedLabel = formatElapsedSeconds(elapsedSec);
  const probeTag = formatProbeCompact(probe);
  const suffix = probeTag ? ` · ${elapsedLabel} · ${probeTag}` : ` · ${elapsedLabel}`;

  if (event.stage === "hashing") {
    return {
      title: `准备第 ${page} 页`,
      detail: `读取本地 PDF · ${elapsedLabel}`,
      compact: `第 ${page} 页 · 读取中${suffix}`,
      progressPercent: null,
    };
  }

  if (event.stage === "slicing") {
    return {
      title: `切出第 ${page} 页`,
      detail: `本地单页处理 · ${elapsedLabel}`,
      compact: `第 ${page} 页 · 切页中${suffix}`,
      progressPercent: null,
    };
  }

  if (event.stage === "extracting-text") {
    return {
      title: `提取第 ${page} 页文字`,
      detail: `本地提取 · ${elapsedLabel}`,
      compact: `第 ${page} 页 · 提取文本${suffix}`,
      progressPercent: null,
    };
  }

  if (event.stage === "fallback-text") {
    return {
      title: `切换清爽文本`,
      detail: `改用纯文本翻译 · ${elapsedLabel}`,
      compact: `第 ${page} 页 · 切换文本${suffix}`,
      progressPercent: null,
    };
  }

  if (event.stage === "uploading") {
    if (event.lengthComputable && event.totalBytes && event.totalBytes > 0) {
      const loaded = Math.min(event.uploadedBytes ?? 0, event.totalBytes);
      const pct = Math.max(0, Math.min(100, Math.round((loaded / event.totalBytes) * 100)));
      const sizeText = `${formatBytesCompact(loaded)} / ${formatBytesCompact(event.totalBytes)}`;
      return {
        title: `上传第 ${page} 页 · ${pct}%`,
        detail: sizeText,
        compact: `第 ${page} 页 · 上传 ${pct}%${suffix}`,
        progressPercent: pct,
      };
    }
    const loadedText =
      event.uploadedBytes && event.uploadedBytes > 0
        ? `已发送 ${formatBytesCompact(event.uploadedBytes)}`
        : `正在上传 · ${elapsedLabel}`;
    return {
      title: `上传第 ${page} 页`,
      detail: loadedText,
      compact: `第 ${page} 页 · 上传中${suffix}`,
      progressPercent: null,
    };
  }

  // waiting-server
  const uploadedSize =
    event.mode === "layout" && event.pageBytes && event.pageBytes > 0
      ? `已上传 ${formatBytesCompact(event.pageBytes)}`
      : event.mode === "layout"
        ? "已上传"
        : "已发送";

  let detail: string;
  if (event.mode === "layout") {
    if (waitingServerSec < 10) {
      detail = `${uploadedSize} · ${elapsedLabel}`;
    } else if (waitingServerSec < 30) {
      detail = `正在翻译 · ${elapsedLabel}`;
    } else {
      detail = `排版渲染中（上限 120s）· ${elapsedLabel}`;
    }
  } else if (waitingServerSec < 10) {
    detail = `${uploadedSize} · ${elapsedLabel}`;
  } else {
    detail = `仍在等待（上限 120s）· ${elapsedLabel}`;
  }

  return {
    title: event.mode === "layout" ? `正在生成第 ${page} 页译文` : `正在翻译第 ${page} 页`,
    detail,
    compact: `第 ${page} 页 · 等待译文${suffix}`,
    progressPercent: null,
  };
}

export function describeConnectionProbe(probe: ConnectionProbeState): {
  text: string;
  tone: "muted" | "ok" | "warn" | "error";
} | null {
  switch (probe.kind) {
    case "idle":
      return null;
    case "probing":
      return { text: "检测连接中…", tone: "muted" };
    case "offline":
      return { text: "本机网络已断开", tone: "error" };
    case "online":
      return { text: `服务在线 · ${probe.latencyMs}ms`, tone: "ok" };
    case "auth-invalid":
      return { text: "登录态失效，请重连", tone: "error" };
    case "unreachable":
      return { text: "暂无法连接服务", tone: "error" };
    case "service-error":
      return { text: probe.message, tone: "warn" };
  }
}

export async function probeServerConnectivity(
  signal?: AbortSignal,
  win?: Window | null,
): Promise<ConnectionProbeState> {
  if (
    win?.navigator?.onLine === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  ) {
    return { kind: "offline" };
  }
  const startedAt = Date.now();
  try {
    await authApi.getMe(undefined, { signal });
    return { kind: "online", latencyMs: Math.max(1, Date.now() - startedAt) };
  } catch (err) {
    if (err instanceof CancelledError || signal?.aborted) {
      return { kind: "idle" };
    }
    if (err instanceof AuthError) {
      return { kind: "auth-invalid" };
    }
    if (err instanceof NetworkError) {
      return { kind: "unreachable" };
    }
    if (err instanceof ThinkLensError) {
      return {
        kind: "service-error",
        message: err.status
          ? `ThinkLens 服务响应异常（HTTP ${err.status}）`
          : err.message || "ThinkLens 服务响应异常",
      };
    }
    return { kind: "unreachable" };
  }
}

export function ensureTranslationProgressStyles(doc: Document): void {
  if (doc.getElementById(PROGRESS_STYLE_ID)) return;
  const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.id = PROGRESS_STYLE_ID;
  style.textContent = `
    .tl-prog-card {
      width: 100%;
      max-width: 264px;
      padding: 18px 20px 16px;
      border-radius: 10px;
      border: 1px solid rgba(128, 128, 128, 0.18);
      background: rgba(255, 255, 255, 0.96);
      color: #1f2937;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.08);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      text-align: center;
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }
    .tl-prog-card--compact {
      max-width: none;
      padding: 14px 12px;
      box-shadow: none;
      background: rgba(128, 128, 128, 0.04);
      border-color: rgba(128, 128, 128, 0.16);
    }
    .tl-prog-spinner {
      width: 20px;
      height: 20px;
      border: 2px solid rgba(10, 133, 163, 0.2);
      border-top-color: #0a85a3;
      border-radius: 50%;
      animation: tl-prog-spin 0.8s linear infinite;
      flex-shrink: 0;
    }
    .tl-prog-title {
      font-size: 13px;
      font-weight: 600;
      line-height: 1.35;
      color: inherit;
    }
    .tl-prog-detail {
      font-size: 11.5px;
      line-height: 1.35;
      font-variant-numeric: tabular-nums;
      opacity: 0.65;
    }
    .tl-prog-track {
      position: relative;
      width: 100%;
      height: 4px;
      border-radius: 999px;
      background: rgba(10, 133, 163, 0.14);
      overflow: hidden;
    }
    .tl-prog-fill {
      position: absolute;
      top: 0;
      left: 0;
      bottom: 0;
      width: 0%;
      border-radius: 999px;
      background: #0a85a3;
      transition: width 0.16s ease-out;
    }
    .tl-prog-track[data-indeterminate="true"] .tl-prog-fill {
      width: 38%;
      transition: none;
      animation: tl-prog-slide 1.35s ease-in-out infinite;
    }
    .tl-prog-probe {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      line-height: 1.35;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(128, 128, 128, 0.1);
      color: inherit;
    }
    .tl-prog-probe[hidden] {
      display: none !important;
    }
    .tl-prog-probe-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      flex-shrink: 0;
    }
    .tl-prog-probe[data-tone="ok"] {
      color: #047857;
      background: rgba(16, 185, 129, 0.14);
    }
    .tl-prog-probe[data-tone="warn"] {
      color: #b45309;
      background: rgba(245, 158, 11, 0.15);
    }
    .tl-prog-probe[data-tone="error"] {
      color: #dc2626;
      background: rgba(239, 68, 68, 0.13);
    }
    .tl-prog-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding-top: 2px;
    }
    .tl-prog-btn {
      padding: 3px 9px;
      border-radius: 5px;
      border: 1px solid rgba(128, 128, 128, 0.32);
      background: transparent;
      color: inherit;
      font-family: inherit;
      font-size: 11px;
      line-height: 1.35;
      cursor: pointer;
      white-space: nowrap;
    }
    .tl-prog-btn:hover:not(:disabled) {
      background: rgba(128, 128, 128, 0.12);
    }
    .tl-prog-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .tl-prog-btn--danger {
      border-color: rgba(220, 38, 38, 0.34);
      color: #dc2626;
    }
    .tl-prog-btn--danger:hover:not(:disabled) {
      background: rgba(220, 38, 38, 0.08);
    }
    @media (prefers-color-scheme: dark) {
      .tl-prog-card {
        background: rgba(37, 37, 38, 0.96);
        border-color: rgba(255, 255, 255, 0.14);
        color: #e5e7eb;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
      }
      .tl-prog-card--compact {
        background: rgba(255, 255, 255, 0.05);
        border-color: rgba(255, 255, 255, 0.12);
        box-shadow: none;
      }
      .tl-prog-probe[data-tone="ok"] {
        color: #34d399;
        background: rgba(16, 185, 129, 0.18);
      }
      .tl-prog-probe[data-tone="warn"] {
        color: #fbbf24;
        background: rgba(245, 158, 11, 0.18);
      }
      .tl-prog-probe[data-tone="error"] {
        color: #f87171;
        background: rgba(239, 68, 68, 0.2);
      }
    }
    @keyframes tl-prog-spin {
      to { transform: rotate(360deg); }
    }
    @keyframes tl-prog-slide {
      0% { transform: translateX(-110%); }
      50% { transform: translateX(95%); }
      100% { transform: translateX(270%); }
    }
  `;
  (doc.head || doc.documentElement)?.appendChild(style);
}

export interface TranslationProgressViewHandle {
  element: HTMLDivElement;
  update: (event: TranslationProgressEvent) => void;
  dispose: () => void;
}

export function createTranslationProgressView(options: {
  doc: Document;
  win?: Window | null;
  pageNumber: number;
  mode: TranslationViewMode;
  compact?: boolean;
  onCompactStatus?: (compactText: string) => void;
  onCancel?: () => void;
  onSwitchToText?: () => void;
  autoProbeAfterSec?: number;
}): TranslationProgressViewHandle {
  const { doc, win, pageNumber, mode, compact, onCompactStatus, onCancel, onSwitchToText } = options;
  const autoProbeSec = options.autoProbeAfterSec ?? AUTO_PROBE_AFTER_SEC;
  ensureTranslationProgressStyles(doc);

  const startedAt = Date.now();
  let waitingServerStartedAt: number | null = null;
  let currentEvent: TranslationProgressEvent = {
    stage: "hashing",
    mode,
    pageNumber,
  };
  let probe: ConnectionProbeState =
    win?.navigator?.onLine === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
      ? { kind: "offline" }
      : { kind: "idle" };
  let autoProbed = false;
  let probing = false;
  let disposed = false;
  const probeController = createAbortController();

  const card = doc.createElement("div");
  card.className = compact ? "tl-prog-card tl-prog-card--compact" : "tl-prog-card";

  const spinner = doc.createElement("div");
  spinner.className = "tl-prog-spinner";

  const titleEl = doc.createElement("div");
  titleEl.className = "tl-prog-title";

  const detailEl = doc.createElement("div");
  detailEl.className = "tl-prog-detail";

  const track = doc.createElement("div");
  track.className = "tl-prog-track";
  const fill = doc.createElement("div");
  fill.className = "tl-prog-fill";
  track.appendChild(fill);

  const probeBadge = doc.createElement("div");
  probeBadge.className = "tl-prog-probe";
  probeBadge.hidden = true;
  const probeDot = doc.createElement("span");
  probeDot.className = "tl-prog-probe-dot";
  const probeText = doc.createElement("span");
  probeBadge.append(probeDot, probeText);

  const actionsRow = doc.createElement("div");
  actionsRow.className = "tl-prog-actions";

  const probeBtn = doc.createElement("button");
  probeBtn.type = "button";
  probeBtn.className = "tl-prog-btn";
  probeBtn.textContent = "检测连接";
  probeBtn.hidden = true;
  probeBtn.title = "发送一次轻量请求确认 ThinkLens 服务是否在线";
  probeBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void runProbe();
  });

  let switchTextBtn: HTMLButtonElement | null = null;
  if (mode === "layout" && onSwitchToText) {
    switchTextBtn = doc.createElement("button");
    switchTextBtn.type = "button";
    switchTextBtn.className = "tl-prog-btn";
    switchTextBtn.textContent = "改用清爽文本";
    switchTextBtn.title = "取消当前等待，立即改用更快的清爽文本模式翻译本页";
    switchTextBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onSwitchToText();
    });
    actionsRow.appendChild(switchTextBtn);
  }

  actionsRow.appendChild(probeBtn);

  if (onCancel) {
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "tl-prog-btn tl-prog-btn--danger";
    cancelBtn.textContent = "取消";
    cancelBtn.title = "取消本次等待（不影响已缓存的其他页面）";
    cancelBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    });
    actionsRow.appendChild(cancelBtn);
  }

  card.append(spinner, titleEl, track, detailEl, probeBadge, actionsRow);

  const render = () => {
    if (disposed) return;
    const now = Date.now();
    const elapsedSec = (now - startedAt) / 1000;
    const waitingServerSec =
      waitingServerStartedAt !== null ? (now - waitingServerStartedAt) / 1000 : 0;

    const copy = formatProgressCopy({
      event: currentEvent,
      waitingServerSec,
      elapsedSec,
      probe,
    });

    titleEl.textContent = copy.title;
    detailEl.textContent = copy.detail;

    if (copy.progressPercent !== null) {
      track.removeAttribute("data-indeterminate");
      fill.style.width = `${copy.progressPercent}%`;
    } else {
      track.setAttribute("data-indeterminate", "true");
      fill.style.width = "";
    }

    const probeDesc = describeConnectionProbe(probe);
    if (probeDesc) {
      probeBadge.hidden = false;
      probeBadge.setAttribute("data-tone", probeDesc.tone);
      probeText.textContent = probeDesc.text;
    } else {
      probeBadge.hidden = true;
      probeBadge.removeAttribute("data-tone");
      probeText.textContent = "";
    }

    const showProbeBtn =
      probing ||
      waitingServerSec >= 15 ||
      probe.kind === "offline" ||
      probe.kind === "unreachable" ||
      probe.kind === "service-error";
    probeBtn.hidden = !showProbeBtn;
    probeBtn.disabled = probing;
    probeBtn.textContent = probing ? "检测中…" : "检测连接";

    if (switchTextBtn) {
      switchTextBtn.hidden = currentEvent.mode === "text";
    }

    onCompactStatus?.(copy.compact);
  };

  const runProbe = async () => {
    if (disposed || probing) return;
    autoProbed = true;
    probing = true;
    probe = { kind: "probing" };
    render();
    const result = await probeServerConnectivity(probeController.signal, win);
    if (disposed) return;
    probing = false;
    probe = result;
    render();
  };

  const onOffline = () => {
    if (disposed) return;
    probe = { kind: "offline" };
    render();
  };

  const onOnline = () => {
    if (disposed) return;
    if (probe.kind === "offline") {
      probe = { kind: "idle" };
      render();
    }
  };

  const eventTarget = win ?? (typeof window !== "undefined" ? window : null);
  eventTarget?.addEventListener?.("offline", onOffline);
  eventTarget?.addEventListener?.("online", onOnline);

  const timer = setInterval(() => {
    if (disposed) return;
    if (
      !autoProbed &&
      !probing &&
      waitingServerStartedAt !== null &&
      (Date.now() - waitingServerStartedAt) / 1000 >= autoProbeSec
    ) {
      autoProbed = true;
      if (
        win?.navigator?.onLine === false ||
        (typeof navigator !== "undefined" && navigator.onLine === false)
      ) {
        probe = { kind: "offline" };
      } else {
        void runProbe();
        return;
      }
    }
    render();
  }, 1000);

  render();

  return {
    element: card,
    update(event: TranslationProgressEvent) {
      if (disposed) return;
      currentEvent = event;
      if (event.stage === "waiting-server") {
        if (waitingServerStartedAt === null) {
          waitingServerStartedAt = Date.now();
        }
      } else if (event.stage === "fallback-text") {
        waitingServerStartedAt = null;
      }
      render();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      probeController.abort();
      eventTarget?.removeEventListener?.("offline", onOffline);
      eventTarget?.removeEventListener?.("online", onOnline);
    },
  };
}
