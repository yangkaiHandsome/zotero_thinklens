import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../src/api/client";
import { translateApi } from "../src/api/translateApi";
import { authService } from "../src/auth/authService";
import { translationCacheStore } from "../src/storage/translationCacheStore";
import * as pdf from "../src/sync/localPdfPageExtractor";
import {
  translateReaderPageStateless,
  translateSelectionStateless,
  type TranslationProgressEvent,
} from "../src/sync/translateService";
import { sha256Hex } from "../src/utils/crypto";
import { CancelledError, NetworkError, ThinkLensError } from "../src/utils/errors";

const bytes = new Uint8Array([37, 80, 68, 70]);
const attachment = {
  fileExists: async () => true,
  getFilePathAsync: async () => "/test/article.pdf",
} as unknown as Zotero.Item;

describe("Reader translation", () => {
  beforeEach(() => {
    vi.stubGlobal("IOUtils", {
      stat: async () => ({ lastModified: 1, size: bytes.length }),
      read: async () => bytes,
    });
    vi.spyOn(authService, "isConnected").mockResolvedValue(true);
    vi.spyOn(translationCacheStore, "get").mockResolvedValue(null);
    vi.spyOn(pdf, "sliceSinglePdfPage").mockResolvedValue({ bytes, pageCount: 2 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("lets a guest translate a page but never a selection, and avoids a fourth upload", async () => {
    vi.mocked(authService.isConnected).mockResolvedValue(false);
    const prefs = new Map<string, unknown>();
    vi.stubGlobal("Zotero", { Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: unknown) => prefs.set(key, value),
    } });
    const request = vi.spyOn(apiClient, "request").mockResolvedValue({
      trial_remaining: 0, html: "<p>译文</p>", has_layout: false,
      target_language: "zh-CN", style: "academic", charged_this_call: false,
    });
    const params = { reader: {}, attachment, mode: "layout" as const, pageNumber: 1 };
    const third = await translateReaderPageStateless(params);
    expect(third.entry.html).toContain("译文");
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      overrideToken: expect.stringMatching(/^zt_trial_/), path: "/zotero/translate/page-layout",
    }));
    await expect(translateReaderPageStateless({ ...params, pageNumber: 2 }))
      .rejects.toMatchObject({ code: "TRIAL_EXHAUSTED" });
    await expect(translateSelectionStateless({ attachment, action: "translate", text: "example" }))
      .rejects.toMatchObject({ status: 401 });
    vi.mocked(translationCacheStore.get).mockResolvedValue(third.entry);
    expect((await translateReaderPageStateless(params)).fromLocalCache).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("uses the PDF fingerprint for both selection actions without uploading the file", async () => {
    const request = vi.spyOn(apiClient, "request").mockResolvedValue({ text: "result" });
    const hash = await sha256Hex(bytes);
    for (const action of ["translate", "explain"] as const) {
      const output = await translateSelectionStateless({ attachment, action, text: "example" });
      expect(output).toBe("result");
      expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
        path: "/zotero/translate/selection",
        json: { text: "example", context: "", action, target_language: "zh-CN", file_sha256: hash },
      }));
    }
  });

  it("does not start a second AI request on a layout timeout", async () => {
    vi.spyOn(translateApi, "translatePageLayout").mockRejectedValue(new NetworkError());
    const extract = vi.spyOn(pdf, "extractPageTextFromZoteroReader");
    await expect(translateReaderPageStateless({
      reader: {}, attachment, mode: "layout", pageNumber: 1,
    })).rejects.toBeInstanceOf(NetworkError);
    expect(extract).not.toHaveBeenCalled();
  });

  it("uses the text cache when layout is busy", async () => {
    vi.spyOn(translateApi, "translatePageLayout").mockRejectedValue(
      new ThinkLensError("busy", { code: "LAYOUT_BUSY", status: 503 }),
    );
    vi.mocked(translationCacheStore.get).mockResolvedValueOnce(null).mockResolvedValueOnce({
      schemaVersion: 1, fileSha256: await sha256Hex(bytes), pageNumber: 1, mode: "text",
      targetLanguage: "zh-CN", style: "academic", hasLayout: false,
      html: "<p>译文</p>", imageDataUrl: null, cachedAt: new Date().toISOString(),
    });
    const result = await translateReaderPageStateless({
      reader: {}, attachment, mode: "layout", pageNumber: 1,
    });
    expect(result.fromLocalCache).toBe(true);
    expect(result.entry.mode).toBe("text");
  });

  it("emits real stages and monotonic upload-to-waiting transition in layout mode", async () => {
    const events: TranslationProgressEvent[] = [];
    vi.spyOn(translationCacheStore, "set").mockResolvedValue(undefined);
    vi.spyOn(translateApi, "translatePageLayout").mockImplementation(async (params) => {
      params.onUploadProgress?.({ loaded: 2, total: 4, lengthComputable: true, done: false });
      params.onUploadProgress?.({ loaded: 4, total: 4, lengthComputable: true, done: true });
      // Late duplicate progress event must not regress waiting-server back to uploading
      params.onUploadProgress?.({ loaded: 3, total: 4, lengthComputable: true, done: false });
      return {
        mode: "layout",
        page_number: 1,
        target_language: "zh-CN",
        style: "academic",
        has_layout: true,
        image_data_url: "data:image/webp;base64,AA==",
        html: "<p>译文</p>",
        charged_this_call: false,
      };
    });

    await translateReaderPageStateless({
      reader: {},
      attachment,
      mode: "layout",
      pageNumber: 1,
      onProgress: (e) => events.push(e),
    });

    expect(events.map((e) => e.stage)).toEqual([
      "hashing",
      "slicing",
      "uploading",
      "uploading",
      "waiting-server",
    ]);
    expect(events[2].uploadedBytes).toBe(0);
    expect(events[3].uploadedBytes).toBe(2);
    expect(events[4].pageBytes).toBe(bytes.byteLength);
  });

  it("does not fall back to text mode when cancelled during slicing", async () => {
    const controller = new AbortController();
    vi.spyOn(pdf, "sliceSinglePdfPage").mockImplementation(async () => {
      controller.abort();
      throw new Error("slice interrupted");
    });
    const textSpy = vi.spyOn(translateApi, "translatePageText");

    await expect(
      translateReaderPageStateless({
        reader: {},
        attachment,
        mode: "layout",
        pageNumber: 1,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(textSpy).not.toHaveBeenCalled();
  });

  it("refreshes user quota in background only when a translation call charged credits", async () => {
    vi.spyOn(translationCacheStore, "set").mockResolvedValue(undefined);
    const refreshSpy = vi.spyOn(authService, "refreshUserStatus").mockResolvedValue(null);
    vi.spyOn(translateApi, "translatePageLayout")
      .mockResolvedValueOnce({
        mode: "layout",
        page_number: 1,
        target_language: "zh-CN",
        style: "academic",
        has_layout: true,
        image_data_url: "data:image/webp;base64,AA==",
        html: "<p>译文</p>",
        charged_this_call: false,
      })
      .mockResolvedValueOnce({
        mode: "layout",
        page_number: 2,
        target_language: "zh-CN",
        style: "academic",
        has_layout: true,
        image_data_url: "data:image/webp;base64,AA==",
        html: "<p>译文</p>",
        charged_this_call: true,
      });

    await translateReaderPageStateless({ reader: {}, attachment, mode: "layout", pageNumber: 1 });
    expect(refreshSpy).not.toHaveBeenCalled();

    await translateReaderPageStateless({ reader: {}, attachment, mode: "layout", pageNumber: 2 });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});
