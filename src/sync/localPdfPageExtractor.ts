import { PDFDocument } from "pdf-lib";
import { MAX_SINGLE_PAGE_PDF_BYTES } from "../config";
import { logger } from "../utils/logger";

export interface SlicedPageResult {
  bytes: Uint8Array;
  pageCount: number;
}

/**
 * Slices a single 1-based page out of a local PDF in pure JavaScript (`pdf-lib`).
 * Runs 100% on the user's computer so only ~100–500 KB is sent to ThinkLens for
 * stateless layout translation — NEVER uploading the entire PDF!
 */
export async function sliceSinglePdfPage(
  sourcePdfBytes: Uint8Array,
  pageNumber: number,
): Promise<SlicedPageResult> {
  // IOUtils may return a typed array from another Zotero global. pdf-lib checks instanceof.
  const bytes = sourcePdfBytes instanceof Uint8Array ? sourcePdfBytes : new Uint8Array(sourcePdfBytes);
  const srcDoc = await PDFDocument.load(bytes, {
    ignoreEncryption: false,
    updateMetadata: false,
  });
  const pageCount = srcDoc.getPageCount();
  if (pageNumber < 1 || pageNumber > pageCount) {
    throw new Error(`页码超出范围（当前第 ${pageNumber} 页，共 ${pageCount} 页）`);
  }

  const outDoc = await PDFDocument.create();
  const [copiedPage] = await outDoc.copyPages(srcDoc, [pageNumber - 1]);
  outDoc.addPage(copiedPage);
  const outBytes = await outDoc.save({ useObjectStreams: true });

  if (outBytes.byteLength > MAX_SINGLE_PAGE_PDF_BYTES) {
    throw new Error("单页 PDF 体积超过 8 MB 限制，已自动切换清爽文本模式");
  }

  return { bytes: outBytes, pageCount };
}

function viewerWindow(reader: any) {
  return reader?._internalReader?._primaryView?._iframeWindow ??
    reader?._iframeWindow?.reader?._primaryView?._iframeWindow ??
    reader?._iframeWindow;
}

/**
 * Extracts readable plain text of `pageNumber` (1-based) directly from Zotero's
 * active built-in PDF.js Reader instance, with zero server IO.
 */
export async function extractPageTextFromZoteroReader(
  reader: any,
  pageNumber: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!reader || signal?.aborted) return null;
  // Reader.open() can resolve before PDF.js attaches its document. Re-read the
  // window because Zotero also replaces the inner iframe while opening a PDF.
  try {
    for (let attempt = 0; attempt < 80; attempt++) {
      const win = viewerWindow(reader);
      if (win?.PDFViewerApplication?.pdfDocument ||
          win?.document?.querySelector?.(`.page[data-page-number="${pageNumber}"] .textLayer`)?.textContent?.trim()) {
        break;
      }
      await new Promise<void>(resolve => setTimeout(resolve, 100));
      if (signal?.aborted) return null;
    }
    const iframeWin = viewerWindow(reader);
    const pdfViewerApp = iframeWin?.PDFViewerApplication;

    // 1. Preferred: PDF.js document getPage().getTextContent()
    const pdfDoc = pdfViewerApp?.pdfDocument;
    if (pdfDoc && typeof pdfDoc.getPage === "function") {
      const page = await pdfDoc.getPage(pageNumber);
      const textContent = await page.getTextContent?.();
      const lines: string[] = [];
      let currentLine = "";
      let lastY: number | null = null;

      for (const item of textContent?.items || []) {
        const str = typeof item?.str === "string" ? item.str : "";
        if (!str) continue;
        const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = str;
        } else {
          currentLine += currentLine && !currentLine.endsWith(" ") && !str.startsWith(" ") ? ` ${str}` : str;
        }
        if (y !== null) lastY = y;
        if (item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = "";
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
      const joined = lines.join("\n").trim();
      if (joined) return joined;
    }

  } catch (err) {
    logger.debug("PDF.js text API unavailable", err);
  }

  try {
    const iframeWin = viewerWindow(reader);
    // 2. Fallback: read rendered PDF.js textLayer DOM for the requested page
    const doc: Document | undefined =
      iframeWin?.document || reader?._iframeWindow?.document;
    const pageEl = doc?.querySelector?.(`.page[data-page-number="${pageNumber}"] .textLayer`);
    const domText = pageEl?.textContent?.trim();
    if (domText) return domText;
  } catch (err) {
    logger.debug("extractPageTextFromZoteroReader fallback failed", err);
  }
  return null;
}

export function getActiveReaderCurrentPage(reader: any): number {
  try {
    const page = viewerWindow(reader)?.PDFViewerApplication?.page;
    if (typeof page === "number" && page >= 1) return page;
    const p1 = reader?._primaryView?.state?.pageIndex;
    if (typeof p1 === "number" && p1 >= 0) return p1 + 1;
    const p2 = reader?._state?.pageIndex;
    if (typeof p2 === "number" && p2 >= 0) return p2 + 1;
    const pdfApp = reader?._iframeWindow?.PDFViewerApplication;
    if (typeof pdfApp?.page === "number" && pdfApp.page >= 1) return pdfApp.page;
  } catch {
    // Ignore
  }
  return 1;
}
