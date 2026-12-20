import { translateApi } from "../api/translateApi";
import { authService } from "../auth/authService";
import { config } from "../config";
import { translationCacheStore } from "../storage/translationCacheStore";
import type {
  CachedPageTranslation,
  TranslationStyle,
  TranslationViewMode,
} from "../types";
import { computeFileSha256AndBytes } from "../utils/crypto";
import { AuthError, CancelledError, ThinkLensError } from "../utils/errors";
import { logger } from "../utils/logger";
import { attachmentFileExists } from "../utils/zoteroCompat";
import {
  extractPageTextFromZoteroReader,
  sliceSinglePdfPage,
} from "./localPdfPageExtractor";

export type TranslationStage =
  | "hashing"
  | "slicing"
  | "extracting-text"
  | "uploading"
  | "waiting-server"
  | "fallback-text";

export interface TranslationProgressEvent {
  stage: TranslationStage;
  mode: TranslationViewMode;
  pageNumber: number;
  pageBytes?: number;
  uploadedBytes?: number;
  totalBytes?: number;
  lengthComputable?: boolean;
  message?: string;
}

export interface PageTranslationResult {
  entry: CachedPageTranslation;
  fromLocalCache: boolean;
  fellBackToText: boolean;
  fallbackNotice?: string;
}

function refreshQuotaInBackground(chargedThisCall?: boolean): void {
  if (!chargedThisCall) return;
  void authService.refreshUserStatus().catch((err) => {
    logger.debug("Post-translation user quota refresh failed", err);
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CancelledError("已取消本次翻译请求。");
  }
}

interface FileFingerprintCache {
  mtime: number;
  size: number;
  sha256: string;
}

// Memoize file SHA-256 by path+mtime+size so flipping pages never re-hashes the same PDF
const fileHashCache = new Map<string, FileFingerprintCache>();

export async function getAttachmentFileAndSha256(attachment: Zotero.Item): Promise<{
  filePath: string;
  sha256: string;
  bytes?: Uint8Array;
}> {
  if (!(await attachmentFileExists(attachment))) {
    throw new ThinkLensError("本地 PDF 文件不存在，请先下载或重新定位该 PDF 附件。", {
      code: "PDF_FILE_MISSING",
    });
  }
  const filePath = await attachment.getFilePathAsync();
  if (!filePath) {
    throw new ThinkLensError("无法获取本地 PDF 文件路径。", { code: "PDF_PATH_MISSING" });
  }

  const stat = await IOUtils.stat(filePath);
  const mtime = Number((stat as any).lastModified || 0);
  const size = Number(stat.size || 0);
  const cached = fileHashCache.get(filePath);
  if (cached && cached.mtime === mtime && cached.size === size) {
    return { filePath, sha256: cached.sha256 };
  }

  const { sha256, bytes } = await computeFileSha256AndBytes(filePath);
  if (fileHashCache.size > 128) {
    const oldest = fileHashCache.keys().next().value;
    if (oldest) fileHashCache.delete(oldest);
  }
  fileHashCache.set(filePath, { mtime, size, sha256 });
  return { filePath, sha256, bytes };
}

export async function getCachedTranslationForPage(params: {
  attachment: Zotero.Item;
  pageNumber: number;
  mode: TranslationViewMode;
  targetLanguage: string;
  style: TranslationStyle;
}): Promise<CachedPageTranslation | null> {
  try {
    const { sha256 } = await getAttachmentFileAndSha256(params.attachment);
    return await translationCacheStore.get({
      fileSha256: sha256,
      pageNumber: params.pageNumber,
      mode: params.mode,
      targetLanguage: params.targetLanguage,
      style: params.style,
    });
  } catch {
    return null;
  }
}

export async function translateReaderPageStateless(params: {
  attachment: Zotero.Item;
  reader: any;
  pageNumber: number;
  mode?: TranslationViewMode;
  targetLanguage?: string;
  style?: TranslationStyle;
  forceRefresh?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: TranslationProgressEvent) => void;
}): Promise<PageTranslationResult> {
  throwIfAborted(params.signal);
  const connected = await authService.isConnected();
  if (!connected) {
    throw new AuthError("尚未连接 ThinkLens 账号，请先授权绑定后再翻译。");
  }
  throwIfAborted(params.signal);

  const mode = params.mode ?? config.getTranslationViewMode();
  const targetLanguage = params.targetLanguage ?? config.getTranslationTargetLanguage();
  const style = params.style ?? config.getTranslationStyle();
  const pageNumber = Math.max(1, Math.floor(params.pageNumber));
  const emit = (event: Omit<TranslationProgressEvent, "pageNumber">) => {
    params.onProgress?.({ ...event, pageNumber });
  };

  emit({ stage: "hashing", mode });
  const fileInfo = await getAttachmentFileAndSha256(params.attachment);
  throwIfAborted(params.signal);
  const fileSha256 = fileInfo.sha256;

  // 1. Local cache hit -> 0ms instant response, ZERO server requests!
  if (!params.forceRefresh) {
    const cached = await translationCacheStore.get({
      fileSha256,
      pageNumber,
      mode,
      targetLanguage,
      style,
    });
    throwIfAborted(params.signal);
    if (cached) {
      return { entry: cached, fromLocalCache: true, fellBackToText: false };
    }
  }

  // 2. Layout mode: slice ONLY current page locally via pdf-lib -> stateless server render
  if (mode === "layout") {
    let fallbackReason: string | undefined;
    let sentToServer = false;
    try {
      emit({ stage: "slicing", mode: "layout" });
      const fullBytes = fileInfo.bytes ?? (await IOUtils.read(fileInfo.filePath));
      throwIfAborted(params.signal);
      const { bytes: singlePageBytes } = await sliceSinglePdfPage(fullBytes, pageNumber);
      throwIfAborted(params.signal);

      const pageBytes = singlePageBytes.byteLength;
      let uploadDone = false;
      emit({
        stage: "uploading",
        mode: "layout",
        pageBytes,
        uploadedBytes: 0,
        totalBytes: pageBytes,
        lengthComputable: true,
      });

      sentToServer = true;
      const res = await translateApi.translatePageLayout({
        pagePdfBytes: singlePageBytes,
        fileSha256,
        pageNumber,
        targetLanguage,
        style,
        signal: params.signal,
        onUploadProgress: (info) => {
          if (uploadDone) return;
          if (info.done || (info.lengthComputable && info.total > 0 && info.loaded >= info.total)) {
            uploadDone = true;
            emit({
              stage: "waiting-server",
              mode: "layout",
              pageBytes,
              uploadedBytes: info.total || pageBytes,
              totalBytes: info.total || pageBytes,
              lengthComputable: true,
            });
            return;
          }
          emit({
            stage: "uploading",
            mode: "layout",
            pageBytes,
            uploadedBytes: info.loaded,
            totalBytes: info.total,
            lengthComputable: info.lengthComputable,
          });
        },
      });
      throwIfAborted(params.signal);

      const entry: CachedPageTranslation = {
        schemaVersion: 1,
        fileSha256,
        pageNumber,
        mode: "layout",
        targetLanguage: res.target_language,
        style: (res.style as TranslationStyle) || style,
        hasLayout: res.has_layout,
        imageDataUrl: res.image_data_url,
        html: res.html,
        layoutError: res.layout_error,
        cachedAt: new Date().toISOString(),
      };
      await translationCacheStore.set(entry);
      refreshQuotaInBackground(res.charged_this_call);
      return { entry, fromLocalCache: false, fellBackToText: false };
    } catch (err) {
      if (err instanceof CancelledError || params.signal?.aborted) {
        throw err instanceof CancelledError ? err : new CancelledError("已取消本次翻译请求。");
      }
      // A timeout may leave the first translation running. Only retry in text
      // mode if slicing failed locally or the server explicitly declined layout.
      const busy = err instanceof ThinkLensError && err.code === "LAYOUT_BUSY";
      if (sentToServer && !busy && !(err instanceof ThinkLensError && err.status === 413)) throw err;
      // Graceful fallback to lightweight text mode when server layout queue is busy or PDF cannot be sliced
      fallbackReason =
        busy
          ? "服务端版式队列繁忙，已自动切换为清爽文本对照翻译"
          : "当前 PDF 无法本地切分单页，已自动降级为清爽文本对照翻译";
      logger.warn(`Layout translation fell back to text mode: ${err instanceof Error ? err.message : String(err)}`);
    }

    const cachedText = !params.forceRefresh && await translationCacheStore.get({
      fileSha256, pageNumber, mode: "text", targetLanguage, style,
    });
    throwIfAborted(params.signal);
    if (cachedText) {
      return { entry: cachedText, fromLocalCache: true, fellBackToText: true, fallbackNotice: fallbackReason };
    }
    emit({ stage: "fallback-text", mode: "text", message: fallbackReason });
    const textEntry = await runStatelessTextTranslation({
      reader: params.reader,
      fileSha256,
      pageNumber,
      targetLanguage,
      style,
      signal: params.signal,
      onProgress: params.onProgress,
    });
    return {
      entry: textEntry,
      fromLocalCache: false,
      fellBackToText: true,
      fallbackNotice: fallbackReason,
    };
  }

  // 3. Text mode: extract current page text locally -> ZERO PyMuPDF, ZERO disk!
  const textEntry = await runStatelessTextTranslation({
    reader: params.reader,
    fileSha256,
    pageNumber,
    targetLanguage,
    style,
    signal: params.signal,
    onProgress: params.onProgress,
  });
  return { entry: textEntry, fromLocalCache: false, fellBackToText: false };
}

async function runStatelessTextTranslation(params: {
  reader: any;
  fileSha256: string;
  pageNumber: number;
  targetLanguage: string;
  style: TranslationStyle;
  signal?: AbortSignal;
  onProgress?: (event: TranslationProgressEvent) => void;
}): Promise<CachedPageTranslation> {
  const emit = (event: Omit<TranslationProgressEvent, "pageNumber">) => {
    params.onProgress?.({ ...event, pageNumber: params.pageNumber });
  };

  throwIfAborted(params.signal);
  emit({ stage: "extracting-text", mode: "text" });
  const pageText = await extractPageTextFromZoteroReader(params.reader, params.pageNumber, params.signal);
  throwIfAborted(params.signal);
  if (!pageText || !pageText.trim()) {
    throw new ThinkLensError(
      "未能提取当前页文字。请等页面加载完成后重试；扫描件可尝试原版式翻译。",
      { code: "SCANNED_PDF_UNSUPPORTED" },
    );
  }

  let uploadDone = false;
  emit({ stage: "uploading", mode: "text" });
  const res = await translateApi.translatePageText({
    fileSha256: params.fileSha256,
    pageNumber: params.pageNumber,
    pageText,
    targetLanguage: params.targetLanguage,
    style: params.style,
    signal: params.signal,
    onUploadProgress: (info) => {
      if (uploadDone) return;
      if (info.done || (info.lengthComputable && info.total > 0 && info.loaded >= info.total)) {
        uploadDone = true;
        emit({ stage: "waiting-server", mode: "text" });
        return;
      }
      emit({
        stage: "uploading",
        mode: "text",
        uploadedBytes: info.loaded,
        totalBytes: info.total,
        lengthComputable: info.lengthComputable,
      });
    },
  });
  throwIfAborted(params.signal);

  const entry: CachedPageTranslation = {
    schemaVersion: 1,
    fileSha256: params.fileSha256,
    pageNumber: params.pageNumber,
    mode: "text",
    targetLanguage: res.target_language,
    style: (res.style as TranslationStyle) || params.style,
    hasLayout: false,
    imageDataUrl: null,
    html: res.html,
    cachedAt: new Date().toISOString(),
  };
  await translationCacheStore.set(entry);
  refreshQuotaInBackground(res.charged_this_call);
  return entry;
}

export async function translateSelectionStateless(params: {
  attachment: Zotero.Item;
  text: string;
  context?: string;
  action: "translate" | "explain";
  targetLanguage?: string;
}): Promise<string> {
  const connected = await authService.isConnected();
  if (!connected) {
    throw new AuthError("尚未连接 ThinkLens 账号，请先在设置中绑定账号。");
  }
  const { sha256 } = await getAttachmentFileAndSha256(params.attachment);
  const res = await translateApi.translateOrExplainSelection({
    fileSha256: sha256,
    text: params.text.trim(),
    context: params.context?.trim() || "",
    action: params.action,
    targetLanguage: params.targetLanguage ?? config.getTranslationTargetLanguage(),
  });
  return res.text;
}
