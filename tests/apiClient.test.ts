import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMultipartBody,
  ThinkLensApiClient,
  zoteroHttpTransport,
  type HttpRequestOptions,
  type UploadProgressInfo,
} from "../src/api/client";
import { AuthError, CancelledError } from "../src/utils/errors";

describe("ThinkLensApiClient", () => {
  it("builds valid binary multipart/form-data payloads preserving PDF bytes", () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
    const { body, contentType } = buildMultipartBody([
      { name: "name", value: "Attention Is All You Need" },
      {
        name: "file",
        value: {
          filename: "attention.pdf",
          contentType: "application/pdf",
          bytes: pdfBytes,
        },
      },
    ]);

    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    const decoded = new TextDecoder().decode(body);
    expect(decoded).toContain('name="name"');
    expect(decoded).toContain("Attention Is All You Need");
    expect(decoded).toContain('filename="attention.pdf"');
    expect(decoded).toContain("%PDF-1.4");
  });

  it("sends required client headers and triggers upgrade hint when header recommends newer version", async () => {
    const seen: HttpRequestOptions[] = [];
    const onUpgradeHint = vi.fn();

    const client = new ThinkLensApiClient(async (req) => {
      seen.push(req);
      return {
        status: 200,
        responseText: JSON.stringify({ ok: true }),
        headers: {
          "x-thinklens-min-plugin-version": "2.0.0",
        },
      };
    });
    client.setCallbacks({ onUpgradeHint });

    const res = await client.request<{ ok: boolean }>({
      method: "GET",
      path: "/zotero/me",
      overrideToken: "tl_pat_testtoken1234567890",
    });

    expect(res.ok).toBe(true);
    expect(seen[0].headers["X-ThinkLens-Client"]).toBe("zotero-plugin");
    expect(seen[0].headers.Authorization).toBe("Bearer tl_pat_testtoken1234567890");
    expect(onUpgradeHint).toHaveBeenCalledWith("2.0.0");
  });

  it("throws AuthError on HTTP 401", async () => {
    const client = new ThinkLensApiClient(async () => ({
      status: 401,
      responseText: JSON.stringify({ detail: { code: "PAT_REVOKED", message: "已撤销" } }),
      headers: {},
    }));

    await expect(
      client.request({
        method: "GET",
        path: "/zotero/me",
        overrideToken: "tl_pat_revokedtoken12345678",
      }),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects immediately with CancelledError when signal is already aborted", async () => {
    const transport = vi.fn();
    const client = new ThinkLensApiClient(transport);
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.request({
        method: "GET",
        path: "/zotero/me",
        overrideToken: "tl_pat_testtoken1234567890",
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("zoteroHttpTransport XHR progress and abort", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function installFakeXhr(onSend: (xhr: any) => void) {
    class FakeUpload {
      listeners = new Map<string, Set<(e: any) => void>>();
      addEventListener(type: string, fn: (e: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
      }
      removeEventListener(type: string, fn: (e: any) => void) {
        this.listeners.get(type)?.delete(fn);
      }
      emit(type: string, evt: any) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt);
      }
    }

    class FakeXhr {
      upload = new FakeUpload();
      status = 0;
      responseText = "";
      response = "";
      timeout = 0;
      responseType = "";
      headers: Record<string, string> = {};
      aborted = false;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader(k: string, v: string) {
        this.headers[k] = v;
      }
      getAllResponseHeaders() {
        return "Content-Type: application/json\r\n";
      }
      send() {
        onSend(this);
      }
      abort() {
        this.aborted = true;
        this.onabort?.();
      }
    }

    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  }

  it("reports upload progress and completion before resolving response", async () => {
    const events: UploadProgressInfo[] = [];
    installFakeXhr((xhr) => {
      xhr.upload.emit("progress", { loaded: 50, total: 100, lengthComputable: true });
      xhr.upload.emit("load", {});
      xhr.status = 200;
      xhr.responseText = JSON.stringify({ ok: true });
      xhr.onload?.();
    });

    const body = new Uint8Array(100);
    const resp = await zoteroHttpTransport({
      method: "POST",
      url: "https://thinklens.cn/api/zotero/translate/page-layout",
      headers: { "Content-Type": "multipart/form-data" },
      body,
      timeoutMs: 120_000,
      onUploadProgress: (info) => events.push(info),
    });

    expect(resp.status).toBe(200);
    expect(resp.headers["content-type"]).toBe("application/json");
    expect(events[0]).toEqual({ loaded: 50, total: 100, lengthComputable: true, done: false });
    expect(events[1]).toEqual({ loaded: 100, total: 100, lengthComputable: true, done: true });
  });

  it("aborts in-flight XHR when AbortSignal triggers", async () => {
    let activeXhr: any = null;
    installFakeXhr((xhr) => {
      activeXhr = xhr;
    });

    const controller = new AbortController();
    const promise = zoteroHttpTransport({
      method: "POST",
      url: "https://thinklens.cn/api/zotero/translate/page-layout",
      headers: {},
      body: new Uint8Array(16),
      timeoutMs: 120_000,
      signal: controller.signal,
    });

    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(CancelledError);
    expect(activeXhr?.aborted).toBe(true);
  });

  it("falls back to Zotero main window XMLHttpRequest when global XMLHttpRequest is absent", async () => {
    const events: UploadProgressInfo[] = [];
    const origZotero = (globalThis as any).Zotero;
    vi.stubGlobal("XMLHttpRequest", undefined);
    class MainWinXhr {
      upload = {
        listeners: new Map<string, Set<(e: any) => void>>(),
        addEventListener(type: string, fn: (e: any) => void) {
          if (!this.listeners.has(type)) this.listeners.set(type, new Set());
          this.listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: (e: any) => void) {
          this.listeners.get(type)?.delete(fn);
        },
      };
      status = 200;
      responseText = JSON.stringify({ ok: true });
      response = "";
      timeout = 0;
      responseType = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      getAllResponseHeaders() {
        return "";
      }
      send() {
        this.onload?.();
      }
    }
    (globalThis as any).Zotero = {
      getMainWindow: () => ({ XMLHttpRequest: MainWinXhr, Uint8Array }),
    };
    try {
      const resp = await zoteroHttpTransport({
        method: "POST",
        url: "https://thinklens.cn/api/zotero/translate/page-layout",
        headers: {},
        body: new Uint8Array([1, 2, 3]),
        timeoutMs: 120_000,
        onUploadProgress: (info) => events.push(info),
      });
      expect(resp.status).toBe(200);
    } finally {
      (globalThis as any).Zotero = origZotero;
    }
  });
});
