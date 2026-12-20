import { authApi } from "../api/authApi";
import { config } from "../config";
import { credentialStore } from "../storage/credentialStore";
import type { UserInfo } from "../types";
import { computeCodeChallengeS256, generateCodeVerifier, generateState } from "../utils/crypto";
import { AuthError, CancelledError, ThinkLensError } from "../utils/errors";
import { logger } from "../utils/logger";
import { getDefaultDeviceName, openExternalUrl } from "../utils/zoteroCompat";
import { localCallbackServer } from "./localCallbackServer";

export interface AuthStateSnapshot {
  connected: boolean;
  user: UserInfo | null;
  serverOrigin: string;
  pairing: {
    active: boolean;
    userCode?: string;
    expiresAt?: number;
  };
}

type AuthListener = (snapshot: AuthStateSnapshot) => void;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AuthService {
  private listeners = new Set<AuthListener>();
  private pairingAbort = false;
  private activePairing: { userCode: string; expiresAt: number } | null = null;
  private lastUserRefreshAttemptAt = 0;
  private refreshInFlight: Promise<UserInfo | null> | null = null;

  subscribe(listener: AuthListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch (err) {
        logger.warn("Auth listener threw error", err);
      }
    }
  }

  getSnapshot(): AuthStateSnapshot {
    const serverOrigin = config.getServerOrigin();
    const token = credentialStore.getCachedToken(serverOrigin);
    const user = token ? config.getCachedUser(serverOrigin) : null;
    return {
      connected: Boolean(token),
      user,
      serverOrigin,
      pairing: this.activePairing
        ? {
            active: true,
            userCode: this.activePairing.userCode,
            expiresAt: this.activePairing.expiresAt,
          }
        : { active: false },
    };
  }

  async init(): Promise<void> {
    const serverOrigin = config.getServerOrigin();
    const token = await credentialStore.loadToken(serverOrigin);
    if (token) {
      // Refresh user status in background without blocking Zotero startup
      void this.refreshUserStatus().catch((err) => {
        logger.warn("Background user refresh failed on startup", err);
      });
    }
    this.emit();
  }

  async isConnected(): Promise<boolean> {
    const token = await credentialStore.loadToken(config.getServerOrigin());
    return Boolean(token);
  }

  async refreshUserStatus(): Promise<UserInfo | null> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    this.lastUserRefreshAttemptAt = Date.now();
    const task = (async () => {
      const serverOrigin = config.getServerOrigin();
      const token = await credentialStore.loadToken(serverOrigin);
      if (!token) {
        config.setCachedUser(null, serverOrigin);
        this.emit();
        return null;
      }

      try {
        const user = await authApi.getMe();
        config.setCachedUser(user, serverOrigin);
        this.emit();
        return user;
      } catch (err) {
        if (err instanceof AuthError) {
          await this.handleUnauthorized();
        }
        throw err;
      }
    })();

    this.refreshInFlight = task;
    try {
      return await task;
    } finally {
      if (this.refreshInFlight === task) {
        this.refreshInFlight = null;
      }
    }
  }

  refreshUserStatusIfStale(maxAgeMs = 60_000): Promise<UserInfo | null> {
    const serverOrigin = config.getServerOrigin();
    if (!credentialStore.getCachedToken(serverOrigin)) {
      return Promise.resolve(null);
    }
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    if (Date.now() - this.lastUserRefreshAttemptAt < maxAgeMs) {
      return Promise.resolve(config.getCachedUser(serverOrigin));
    }
    return this.refreshUserStatus();
  }

  async handleUnauthorized(): Promise<void> {
    const serverOrigin = config.getServerOrigin();
    this.lastUserRefreshAttemptAt = 0;
    await credentialStore.clearToken(serverOrigin);
    config.setCachedUser(null, serverOrigin);
    this.emit();
  }

  /**
   * Primary zero-friction binding: RFC 8628 device pairing + PKCE S256 polling.
   * Works across Zotero 7/8/9/10 regardless of local port 23119 or browser restrictions.
   */
  async connectWithDevicePairing(onStatus?: (message: string, userCode?: string) => void): Promise<UserInfo> {
    this.cancelPairing();
    this.pairingAbort = false;

    const serverOrigin = config.getServerOrigin();
    const deviceName = getDefaultDeviceName();
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await computeCodeChallengeS256(codeVerifier);
    const state = generateState();

    onStatus?.("正在向 ThinkLens 申请设备配对码…");
    const started = await authApi.deviceStart({
      code_challenge: codeChallenge,
      device_name: deviceName,
      state,
    });

    const expiresAt = Date.now() + started.expires_in * 1000;
    this.activePairing = { userCode: started.user_code, expiresAt };
    this.emit();

    const authUrl = new URL("/zotero/authorize", serverOrigin);
    authUrl.searchParams.set("user_code", started.user_code);
    authUrl.searchParams.set("device_name", deviceName);
    openExternalUrl(authUrl.toString());

    onStatus?.(
      `请在浏览器中核对配对码 ${started.user_code} 并点击「同意授权」…`,
      started.user_code,
    );

    const basePollIntervalMs = Math.max(2000, (started.interval || 3) * 1000);
    const pollingStartedAt = Date.now();
    try {
      while (Date.now() < expiresAt) {
        if (this.pairingAbort) {
          throw new CancelledError("已取消账号授权。");
        }
        const elapsedMs = Date.now() - pollingStartedAt;
        const nextIntervalMs = elapsedMs >= 30_000 ? Math.max(basePollIntervalMs, 5000) : basePollIntervalMs;
        await sleep(nextIntervalMs);
        if (this.pairingAbort) {
          throw new CancelledError("已取消账号授权。");
        }

        const polled = await authApi.devicePoll({
          device_code: started.device_code,
          code_verifier: codeVerifier,
          device_name: deviceName,
        });

        if (polled.status === "pending") {
          continue;
        }
        if (polled.status === "denied") {
          throw new ThinkLensError("您在浏览器中取消了本次授权。", { code: "AUTH_DENIED" });
        }
        if (polled.status === "expired") {
          throw new ThinkLensError("配对码已过期，请重新点击「一键连接 ThinkLens」。", {
            code: "AUTH_EXPIRED",
          });
        }
        if (polled.status === "approved" && polled.access_token) {
          await credentialStore.saveToken(polled.access_token, serverOrigin);
          const user = polled.user ?? (await authApi.getMe(polled.access_token));
          this.lastUserRefreshAttemptAt = Date.now();
          config.setCachedUser(user, serverOrigin);
          logger.info(`Connected ThinkLens account via device pairing`);
          return user;
        }
      }

      throw new ThinkLensError("等待浏览器授权超时（5 分钟），请重试或使用手动绑定令牌。", {
        code: "AUTH_TIMEOUT",
      });
    } finally {
      this.activePairing = null;
      this.emit();
    }
  }

  cancelPairing(): void {
    this.pairingAbort = true;
    this.activePairing = null;
    localCallbackServer.unregister();
    this.emit();
  }

  /**
   * Manual fallback: paste a `tl_pat_...` generated from ThinkLens Web Settings.
   */
  async connectWithManualToken(rawToken: string): Promise<UserInfo> {
    const clean = rawToken.trim();
    if (!clean.startsWith("tl_pat_") || clean.length < 24) {
      throw new ThinkLensError("绑定令牌格式不正确，应以 tl_pat_ 开头。", {
        code: "INVALID_TOKEN_FORMAT",
      });
    }

    const serverOrigin = config.getServerOrigin();
    const user = await authApi.getMe(clean);
    this.pairingAbort = true;
    this.activePairing = null;
    localCallbackServer.unregister();
    await credentialStore.saveToken(clean, serverOrigin);
    this.lastUserRefreshAttemptAt = Date.now();
    config.setCachedUser(user, serverOrigin);
    logger.info(`Connected ThinkLens account via manual token`);
    this.emit();
    return user;
  }

  async disconnect(): Promise<void> {
    this.cancelPairing();
    const serverOrigin = config.getServerOrigin();
    const token = await credentialStore.loadToken(serverOrigin);
    if (token) {
      try {
        await authApi.revokeCurrentToken();
      } catch (err) {
        logger.warn("Best-effort token revocation failed during disconnect", err);
      }
    }
    this.lastUserRefreshAttemptAt = 0;
    await credentialStore.clearToken(serverOrigin);
    config.setCachedUser(null, serverOrigin);
    this.emit();
  }

  async switchServerOrigin(rawUrl: string): Promise<string> {
    this.cancelPairing();
    this.lastUserRefreshAttemptAt = 0;
    const nextOrigin = config.setServerOrigin(rawUrl);
    await credentialStore.loadToken(nextOrigin);
    this.emit();
    return nextOrigin;
  }

  shutdown(): void {
    this.cancelPairing();
    this.listeners.clear();
  }
}

export const authService = new AuthService();
