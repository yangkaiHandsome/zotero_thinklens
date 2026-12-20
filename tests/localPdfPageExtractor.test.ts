import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  getActiveReaderCurrentPage,
  extractPageTextFromZoteroReader,
  sliceSinglePdfPage,
} from "../src/sync/localPdfPageExtractor";

async function buildSampleThreePagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]); // page 1
  doc.addPage([500, 700]); // page 2
  doc.addPage([600, 800]); // page 3
  return await doc.save();
}

describe("localPdfPageExtractor", () => {
  it("slices exactly one requested page out of a multi-page PDF locally", async () => {
    const sourceBytes = await buildSampleThreePagePdf();
    const result = await sliceSinglePdfPage(sourceBytes, 2);

    expect(result.pageCount).toBe(3);
    expect(result.bytes.byteLength).toBeGreaterThan(0);

    const slicedDoc = await PDFDocument.load(result.bytes);
    expect(slicedDoc.getPageCount()).toBe(1);
    const { width, height } = slicedDoc.getPage(0).getSize();
    expect(Math.round(width)).toBe(500);
    expect(Math.round(height)).toBe(700);
  });

  it("rejects out-of-range page numbers cleanly", async () => {
    const sourceBytes = await buildSampleThreePagePdf();
    await expect(sliceSinglePdfPage(sourceBytes, 0)).rejects.toThrow(/页码超出范围/);
    await expect(sliceSinglePdfPage(sourceBytes, 4)).rejects.toThrow(/页码超出范围/);
  });

  it("reads 1-based current page number from Zotero Reader state shapes", () => {
    expect(getActiveReaderCurrentPage({ _primaryView: { state: { pageIndex: 4 } } })).toBe(5);
    expect(getActiveReaderCurrentPage({ _state: { pageIndex: 2 } })).toBe(3);
    expect(getActiveReaderCurrentPage({ _iframeWindow: { PDFViewerApplication: { page: 7 } } })).toBe(7);
    expect(getActiveReaderCurrentPage(null)).toBe(1);
  });
});

describe("text extraction during reader startup", () => {
  it("waits for the inner PDF window while retaining the requested page", async () => {
    vi.useFakeTimers();
    try {
      const reader: any = { _iframeWindow: {} };
      const result = extractPageTextFromZoteroReader(reader, 2);
      const getPage = vi.fn(async () => ({
        getTextContent: async () => ({ items: [{ str: "Second page" }] }),
      }));
      await vi.advanceTimersByTimeAsync(300);
      reader._internalReader = { _primaryView: { _iframeWindow: {
        PDFViewerApplication: { pdfDocument: { getPage } },
      } } };
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBe("Second page");
      expect(getPage).toHaveBeenCalledWith(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for selectable text when the document API returns empty content", async () => {
    vi.useFakeTimers();
    try {
      const layer = { textContent: "" };
      const getPage = vi.fn(async () => ({ getTextContent: async () => ({ items: [] }) }));
      const reader = { _iframeWindow: {
        PDFViewerApplication: { pdfDocument: { getPage } },
        document: { querySelector: () => layer },
      } };
      const result = extractPageTextFromZoteroReader(reader, 1);
      await vi.advanceTimersByTimeAsync(800);
      layer.textContent = "Rendered after the document loaded";
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBe(layer.textContent);
      expect(getPage).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting on cancellation and times out if a document never loads", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const result = extractPageTextFromZoteroReader({}, 1, controller.signal);
      controller.abort();
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBeNull();
      const missing = extractPageTextFromZoteroReader({}, 1);
      await vi.advanceTimersByTimeAsync(8000);
      expect(await missing).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
