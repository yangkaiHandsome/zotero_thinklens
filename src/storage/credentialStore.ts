import { config, normalizeServerOrigin } from "../config";
import { logger } from "../utils/logger";

const LOGIN_ORIGIN = "chrome://zotero-thinklens";
const USERNAME_KEY = "thinklens-pat";

/**
 * Stores Zotero plugin Personal Access Tokens isolated by normalized serverOrigin.
 * Primary backend: Mozilla/Zotero LoginManager (`Services.logins`).
 * Never writes PATs to general preferences when LoginManager is available, and never
 * reuses credentials across different server origins (prod vs dev vs localhost).
 */
export class CredentialStore {
  private memoryCache = new Map<string, string>();
  private initialized = false;

  private getLoginManager(): any | null {
    try {
      if (typeof Services !== "undefined" && (Services as any).logins) {
        return (Services as any).logins;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  private createLoginInfo(realm: string, token: string): any {
    const nsLoginInfo = Components.Constructor(
      "@mozilla.org/login-manager/loginInfo;1",
      "nsILoginInfo",
      "init",
    );
    return new (nsLoginInfo as any)(LOGIN_ORIGIN, null, realm, USERNAME_KEY, token, "", "");
  }

  private async findLoginsAsync(lm: any, realm: string): Promise<any[]> {
    if (typeof lm.searchLoginsAsync === "function") {
      try {
        const classes = Components.classes as Record<string, any>;
        const interfaces = Components.interfaces as Record<string, any>;
        const propBag = classes["@mozilla.org/hash-property-bag;1"].createInstance(
          interfaces.nsIWritablePropertyBag2,
        );
        propBag.setPropertyAsAString("origin", LOGIN_ORIGIN);
        propBag.setPropertyAsAString("httpRealm", realm);
        return await lm.searchLoginsAsync(propBag);
      } catch {
        // Fallback to findLogins
      }
    }
    if (typeof lm.findLogins === "function") {
      try {
        return lm.findLogins(LOGIN_ORIGIN, null, realm) || [];
      } catch {
        return [];
      }
    }
    return [];
  }

  async init(serverOrigin = config.getServerOrigin()): Promise<void> {
    this.initialized = true;
    await this.loadToken(serverOrigin);
  }

  getCachedToken(serverOrigin = config.getServerOrigin()): string | null {
    const key = normalizeServerOrigin(serverOrigin);
    return this.memoryCache.get(key) ?? null;
  }

  async loadToken(serverOrigin = config.getServerOrigin()): Promise<string | null> {
    const key = normalizeServerOrigin(serverOrigin);
    const cached = this.memoryCache.get(key);
    if (cached) return cached;

    const lm = this.getLoginManager();
    if (!lm) return null;

    try {
      const logins = await this.findLoginsAsync(lm, key);
      const match = logins.find((l: any) => l?.username === USERNAME_KEY && l?.password);
      if (match?.password) {
        this.memoryCache.set(key, String(match.password));
        return String(match.password);
      }
    } catch (err) {
      logger.warn("Failed to read credential from Services.logins", err);
    }
    return null;
  }

  async saveToken(token: string, serverOrigin = config.getServerOrigin()): Promise<void> {
    const key = normalizeServerOrigin(serverOrigin);
    const clean = token.trim();
    if (!clean) {
      await this.clearToken(key);
      return;
    }

    this.memoryCache.set(key, clean);
    const lm = this.getLoginManager();
    if (!lm) {
      logger.warn("Services.logins unavailable; token held in memory only");
      return;
    }

    try {
      const existing = await this.findLoginsAsync(lm, key);
      const nextLogin = this.createLoginInfo(key, clean);
      const oldLogin = existing.find((l: any) => l?.username === USERNAME_KEY);
      if (oldLogin) {
        lm.modifyLogin(oldLogin, nextLogin);
      } else if (typeof lm.addLoginAsync === "function") {
        await lm.addLoginAsync(nextLogin);
      } else {
        lm.addLogin(nextLogin);
      }
    } catch (err) {
      logger.error("Failed to persist token into Services.logins", err);
    }
  }

  async clearToken(serverOrigin = config.getServerOrigin()): Promise<void> {
    const key = normalizeServerOrigin(serverOrigin);
    this.memoryCache.delete(key);
    const lm = this.getLoginManager();
    if (!lm) return;

    try {
      const existing = await this.findLoginsAsync(lm, key);
      for (const login of existing) {
        if (login?.username === USERNAME_KEY) {
          lm.removeLogin(login);
        }
      }
    } catch (err) {
      logger.warn("Failed to remove token from Services.logins", err);
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }
}

export const credentialStore = new CredentialStore();
