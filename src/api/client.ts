import { config, isAllowedServerUrl, PLUGIN_VERSION } from "../config";
import { credentialStore } from "../storage/credentialStore";
import {
  AuthError,
  CancelledError,
  classifyHttpError,
  compareSemver,
  NetworkError,
  RateLimitError,
} from "../utils/errors";
import { logger } from "../utils/logger";
import { getZoteroVersion } from "../utils/zoteroCompat";

export interface HttpResponse {
  status: number;
  responseText: string;
  headers: Record<string, string>;
}

export interface UploadProgressInfo {
  loaded: number;
  total: number;
  lengthComputable: boolean;
  done?: boolean;
}

export interface HttpRequestOptions {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs: number;
  signal?: AbortSignal;
  onUploadProgress?: (info: UploadProgressInfo) => void;
}

export type HttpTransport = (req: HttpRequestOptions) => Promise<HttpResponse>;

function parseResponseHeaders(xhr: XMLHttpRequest): Record<string, string> {
  const map: Record<string, string> = {};
  try {
    const raw = xhr.getAllResponseHeaders() || "";
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const key = line.slice(0, idx).trim().toLowerCase();
        const val = line.slice(idx + 1).trim();
        map[key] = val;
      }
    }
  } catch {
    // Ignore
  }
  return map;
}

function getXhrConstructor(): {
  ctor: new () => XMLHttpRequest;
  ownerWin: any;
} | null {
  if (typeof XMLHttpRequest === "function") {
    return { ctor: XMLHttpRequest, ownerWin: null };
  }
  try {
    const win =
      typeof Zotero !== "undefined" && typeof Zotero.getMainWindow === "function"
        ? (Zotero.getMainWindow() as any)
        : null;
    if (win && typeof win.XMLHttpRequest === "function") {
      return { ctor: win.XMLHttpRequest, ownerWin: win };
    }
  } catch {
    // Ignore
  }
  return null;
}

function toXhrBody(
  body: string | Uint8Array | undefined,
  ownerWin: any,
): string | ArrayBuffer | null {
  if (body === undefined) return null;
  if (typeof body === "string") return body;
  if (ownerWin && typeof ownerWin.Uint8Array === "function") {
    const copy = new ownerWin.Uint8Array(body.byteLength);
    copy.set(body);
    return copy.buffer;
  }
  return new Uint8Array(body).buffer;
}

function xhrHttpTransport(
  req: HttpRequestOptions,
  XhrCtor: new () => XMLHttpRequest,
  ownerWin: any,
): Promise<HttpResponse> {
  if (req.signal?.aborted) {
    return Promise.reject(new CancelledError("已取消本次请求。"));
  }

  return new Promise<HttpResponse>((resolve, reject) => {
    const xhr = new XhrCtor();
    let settled = false;

    const cleanup = () => {
      if (req.signal) {
        req.signal.removeEventListener("abort", onAbort);
      }
      if (xhr.upload) {
        xhr.upload.removeEventListener("progress", onUploadProgress);
        xhr.upload.removeEventListener("load", onUploadLoad);
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (resp: HttpResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(resp);
    };

    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        // Ignore abort errors after termination
      }
      fail(new CancelledError("已取消本次请求。"));
    };

    const onUploadProgress = (evt: ProgressEvent) => {
      req.onUploadProgress?.({
        loaded: evt.loaded,
        total: evt.total,
        lengthComputable: evt.lengthComputable,
        done: evt.lengthComputable && evt.total > 0 && evt.loaded >= evt.total,
      });
    };

    const onUploadLoad = () => {
      const total =
        typeof req.body === "string"
          ? req.body.length
          : req.body
            ? req.body.byteLength
            : 0;
      req.onUploadProgress?.({
        loaded: total,
        total,
        lengthComputable: total > 0,
        done: true,
      });
    };

    try {
      xhr.open(req.method, req.url, true);
      xhr.timeout = req.timeoutMs;
      xhr.responseType = "text";
      for (const [k, v] of Object.entries(req.headers)) {
        xhr.setRequestHeader(k, v);
      }

      if (req.onUploadProgress && xhr.upload) {
        xhr.upload.addEventListener("progress", onUploadProgress);
        xhr.upload.addEventListener("load", onUploadLoad);
      }

      if (req.signal) {
        req.signal.addEventListener("abort", onAbort, { once: true });
      }

      xhr.onload = () => {
        succeed({
          status: xhr.status,
          responseText: typeof xhr.responseText === "string" ? xhr.responseText : String(xhr.response || ""),
          headers: parseResponseHeaders(xhr),
        });
      };
      xhr.ontimeout = () => {
        fail(new NetworkError("请求超时，服务端处理时间过长，请稍后重试。"));
      };
      xhr.onerror = () => {
        fail(new NetworkError("网络连接失败或中断，请检查网络或服务端状态后重试。"));
      };
      xhr.onabort = () => {
        fail(new CancelledError("已取消本次请求。"));
      };

      xhr.send(toXhrBody(req.body, ownerWin));
    } catch (err: any) {
      fail(
        new NetworkError(
          err?.message ? `网络请求失败：${err.message}` : "网络请求失败或超时，请稍后重试。",
        ),
      );
    }
  });
}

export const zoteroHttpTransport: HttpTransport = async (req) => {
  if (req.signal?.aborted) {
    throw new CancelledError("已取消本次请求。");
  }
  if (req.signal || req.onUploadProgress) {
    const xhrInfo = getXhrConstructor();
    if (xhrInfo) {
      return xhrHttpTransport(req, xhrInfo.ctor, xhrInfo.ownerWin);
    }
  }
  try {
    const xhr = await Zotero.HTTP.request(req.method, req.url, {
      headers: req.headers,
      body: req.body as any,
      timeout: req.timeoutMs,
      successCodes: false,
      responseType: "text",
    });
    return {
      status: xhr.status,
      responseText: typeof xhr.responseText === "string" ? xhr.responseText : String(xhr.response || ""),
      headers: parseResponseHeaders(xhr),
    };
  } catch (err: any) {
    // Zotero.HTTP.request throws with `.xmlhttp` on non-2xx if successCodes not false, or on timeout/network
    if (err?.xmlhttp && typeof err.xmlhttp.status === "number" && err.xmlhttp.status > 0) {
      return {
        status: err.xmlhttp.status,
        responseText: err.xmlhttp.responseText || "",
        headers: parseResponseHeaders(err.xmlhttp),
      };
    }
    throw new NetworkError(
      err?.message ? `网络请求失败：${err.message}` : "网络请求失败或超时，请稍后重试。",
    );
  }
};

export interface MultipartPart {
  name: string;
  value: string | { filename: string; contentType: string; bytes: Uint8Array };
}

export function buildMultipartBody(parts: MultipartPart[]): {
  body: Uint8Array;
  contentType: string;
} {
  const boundary = `----ThinkLensZotero${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];

  for (const part of parts) {
    if (typeof part.value === "string") {
      const header =
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${part.name}"\r\n\r\n` +
        `${part.value}\r\n`;
      chunks.push(encoder.encode(header));
    } else {
      const safeFilename = part.value.filename.replace(/["\r\n\\]/g, "_");
      const header =
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${part.name}"; filename="${safeFilename}"\r\n` +
        `Content-Type: ${part.value.contentType}\r\n\r\n`;
      chunks.push(encoder.encode(header));
      chunks.push(part.value.bytes);
      chunks.push(encoder.encode("\r\n"));
    }
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));

  const totalLength = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }

  return {
    body: combined,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.reject(new CancelledError("已取消本次请求。"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError("已取消本次请求。"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class ThinkLensApiClient {
  private transport: HttpTransport;
  private onUpgradeHint?: (minVersion: string) => void;
  private onAuthInvalid?: () => void;

  constructor(transport: HttpTransport = zoteroHttpTransport) {
    this.transport = transport;
  }

  setCallbacks(callbacks: {
    onUpgradeHint?: (minVersion: string) => void;
    onAuthInvalid?: () => void;
  }): void {
    this.onUpgradeHint = callbacks.onUpgradeHint;
    this.onAuthInvalid = callbacks.onAuthInvalid;
  }

  async request<T>(options: {
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    path: string;
    query?: Record<string, string | number | undefined | null>;
    json?: unknown;
    multipart?: MultipartPart[];
    auth?: boolean;
    overrideToken?: string;
    timeoutMs?: number;
    retryOn429?: boolean;
    signal?: AbortSignal;
    onUploadProgress?: (info: UploadProgressInfo) => void;
  }): Promise<T> {
    if (options.signal?.aborted) {
      throw new CancelledError("已取消本次请求。");
    }
    const requireAuth = options.auth !== false;
    const serverOrigin = config.getServerOrigin();
    if (!isAllowedServerUrl(serverOrigin)) {
      throw new NetworkError("请在 ThinkLens 设置中将远程服务地址改为 HTTPS。");
    }
    let token = options.overrideToken;
    if (requireAuth && !token) {
      token = (await credentialStore.loadToken(serverOrigin)) ?? undefined;
      if (!token) {
        throw new AuthError("尚未连接 ThinkLens 账号，请先在设置中绑定账号。");
      }
    }

    const url = new URL(`${serverOrigin}/api${options.path.startsWith("/") ? options.path : `/${options.path}`}`);
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined && v !== null && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-ThinkLens-Client": "zotero-plugin",
      "X-ThinkLens-Plugin-Version": PLUGIN_VERSION,
      "X-Zotero-Version": getZoteroVersion(),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let body: string | Uint8Array | undefined;
    if (options.multipart) {
      const built = buildMultipartBody(options.multipart);
      body = built.body;
      headers["Content-Type"] = built.contentType;
    } else if (options.json !== undefined) {
      body = JSON.stringify(options.json);
      headers["Content-Type"] = "application/json";
    }

    const maxRetries = options.retryOn429 === false ? 0 : 3;
    const timeoutMs = options.timeoutMs ?? 60_000;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (options.signal?.aborted) {
        throw new CancelledError("已取消本次请求。");
      }
      const resp = await this.transport({
        method: options.method,
        url: url.toString(),
        headers,
        body,
        timeoutMs,
        signal: options.signal,
        onUploadProgress: options.onUploadProgress,
      });

      const minPluginVer = resp.headers["x-thinklens-min-plugin-version"];
      if (minPluginVer && compareSemver(PLUGIN_VERSION, minPluginVer) < 0) {
        logger.warn(`Server recommends minimum plugin version ${minPluginVer} (current ${PLUGIN_VERSION})`);
        this.onUpgradeHint?.(minPluginVer);
      }

      if (resp.status >= 200 && resp.status < 300) {
        if (resp.status === 204 || !resp.responseText.trim()) {
          return undefined as T;
        }
        try {
          return JSON.parse(resp.responseText) as T;
        } catch {
          return resp.responseText as unknown as T;
        }
      }

      let parsedBody: unknown = resp.responseText;
      try {
        if (resp.responseText.trim()) {
          parsedBody = JSON.parse(resp.responseText);
        }
      } catch {
        // Keep plain string
      }

      const err = classifyHttpError(resp.status, parsedBody, minPluginVer);

      if (err instanceof RateLimitError && attempt < maxRetries) {
        const delayMs = 2000 * Math.pow(2, attempt);
        logger.warn(`HTTP 429 on ${options.method} ${options.path}; retrying in ${delayMs}ms`);
        await sleep(delayMs, options.signal);
        continue;
      }

      if (err instanceof AuthError && requireAuth && !options.overrideToken) {
        this.onAuthInvalid?.();
      }
      throw err;
    }

    throw new RateLimitError();
  }
}

export const apiClient = new ThinkLensApiClient();
