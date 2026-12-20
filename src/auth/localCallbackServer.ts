import { logger } from "../utils/logger";

const ENDPOINT_PATH = "/thinklens/auth-callback";
const DEFAULT_TTL_MS = 5 * 60 * 1000;

export interface CallbackResult {
  code: string;
  state: string;
}

/**
 * Registers a short-lived local HTTP endpoint on Zotero's built-in server (127.0.0.1:23119)
 * strictly for optional classic PKCE redirect callbacks.
 * Sets `allowRequestsFromUnsafeWebContent = true` (required on Zotero 10+) and automatically
 * unregisters after the first valid callback, manual cancel, or 5-minute TTL.
 */
export class LocalCallbackServer {
  private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private activeState: string | null = null;

  isAvailable(): boolean {
    try {
      return Boolean((Zotero as any).Server?.Endpoints);
    } catch {
      return false;
    }
  }

  registerOnce(
    expectedState: string,
    onCode: (result: CallbackResult) => void,
    ttlMs = DEFAULT_TTL_MS,
  ): boolean {
    this.unregister();
    if (!this.isAvailable()) return false;

    this.activeState = expectedState;
    const checkState = () => this.activeState;
    const unregisterEndpoint = () => this.unregister();

    const EndpointCtor = function () {};
    EndpointCtor.prototype = {
      supportedMethods: ["GET"],
      supportedDataTypes: ["*"],
      permitBookmarklet: false,
      allowRequestsFromUnsafeWebContent: true,
      init(requestData: any) {
        const searchParams: URLSearchParams | undefined = requestData?.searchParams;
        const code = searchParams?.get("code")?.trim() || "";
        const state = searchParams?.get("state")?.trim() || "";

        if (!code || !state || state !== checkState()) {
          logger.warn("Rejected local auth callback due to invalid or mismatched state");
          return [
            400,
            "text/html; charset=utf-8",
            "<!doctype html><html><body style='font-family:sans-serif;padding:40px;text-align:center'><h2>授权校验失败</h2><p>State 不匹配或已过期，请返回 Zotero 重新发起连接。</p></body></html>",
          ];
        }

        unregisterEndpoint();
        setTimeout(() => onCode({ code, state }), 0);

        return [
          200,
          "text/html; charset=utf-8",
          "<!doctype html><html><body style='font-family:sans-serif;padding:40px;text-align:center'><h2>ThinkLens 授权成功</h2><p>已成功连接 Zotero，您可以关闭此页面返回 Zotero。</p></body></html>",
        ];
      },
    };

    try {
      (Zotero as any).Server.Endpoints[ENDPOINT_PATH] = EndpointCtor;
      this.cleanupTimer = setTimeout(() => {
        this.unregister();
      }, ttlMs);
      return true;
    } catch (err) {
      logger.warn("Failed to register local auth callback endpoint", err);
      this.activeState = null;
      return false;
    }
  }

  unregister(): void {
    if (this.cleanupTimer !== null) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.activeState = null;
    try {
      const endpoints = (Zotero as any).Server?.Endpoints;
      if (endpoints && ENDPOINT_PATH in endpoints) {
        delete endpoints[ENDPOINT_PATH];
      }
    } catch {
      // Ignore during shutdown
    }
  }
}

export const localCallbackServer = new LocalCallbackServer();
