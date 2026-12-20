import type {
  FolderMappingMode,
  OpenViewMode,
  TranslationStyle,
  TranslationViewMode,
  UserInfo,
} from "./types";

declare const __THINKLENS_PLUGIN_VERSION__: string | undefined;
declare const __THINKLENS_ADDON_ID__: string | undefined;

export const ADDON_ID =
  typeof __THINKLENS_ADDON_ID__ !== "undefined" ? __THINKLENS_ADDON_ID__ : "thinklens@thinklens.cn";
export const PLUGIN_VERSION =
  typeof __THINKLENS_PLUGIN_VERSION__ !== "undefined" ? __THINKLENS_PLUGIN_VERSION__ : "1.0.0";
export const PREF_PREFIX = "extensions.thinklens.";
export const DEFAULT_SERVER_ORIGIN = "https://thinklens.cn";
export const MAX_PDF_SIZE_BYTES = 50 * 1024 * 1024;
export const MAX_SINGLE_PAGE_PDF_BYTES = 8 * 1024 * 1024;
export const DEFAULT_ATTACHMENT_PLACEHOLDER = "__none__";

export function isAllowedServerUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return false;
    return url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  } catch {
    return false;
  }
}

export function normalizeServerOrigin(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return DEFAULT_SERVER_ORIGIN;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return DEFAULT_SERVER_ORIGIN;
    }
    return url.origin;
  } catch {
    return DEFAULT_SERVER_ORIGIN;
  }
}

function getPref<T>(key: string, fallback: T): T {
  try {
    const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
    if (val === undefined || val === null) return fallback;
    return val as T;
  } catch {
    return fallback;
  }
}

function setPref(key: string, value: string | number | boolean): void {
  try {
    Zotero.Prefs.set(PREF_PREFIX + key, value, true);
  } catch {
    // Ignore outside Zotero runtime
  }
}

export const config = {
  getServerOrigin(): string {
    return normalizeServerOrigin(String(getPref("serverUrl", DEFAULT_SERVER_ORIGIN)));
  },

  setServerOrigin(raw: string): string {
    if (raw.trim() && !isAllowedServerUrl(raw)) {
      throw new Error("请输入 HTTPS 服务地址，不含账号、路径或参数。HTTP 仅可用于本机调试。");
    }
    const normalized = normalizeServerOrigin(raw);
    setPref("serverUrl", normalized);
    return normalized;
  },

  getApiBaseUrl(): string {
    return `${this.getServerOrigin()}/api`;
  },

  getWebUrl(path: string, expectedUserId?: string): string {
    const base = this.getServerOrigin();
    const url = new URL(path.startsWith("/") ? path : `/${path}`, base);
    if (expectedUserId) {
      url.searchParams.set("zotero_user", expectedUserId);
    }
    return url.toString();
  },

  getFeedbackUrl(options: {
    source: string;
    expectedUserId?: string;
    pluginVersion?: string;
    zoteroVersion?: string;
    page?: number;
    mode?: TranslationViewMode;
  }): string {
    // ThinkLens web hosts the「帮助与反馈」entry on /projects (no standalone /feedback route).
    const url = new URL(this.getWebUrl("/projects", options.expectedUserId));
    url.searchParams.set("feedback", "1");
    url.searchParams.set("source", options.source);
    if (options.pluginVersion) {
      url.searchParams.set("plugin", options.pluginVersion);
    }
    if (options.zoteroVersion && options.zoteroVersion !== "unknown") {
      url.searchParams.set("zotero", options.zoteroVersion);
    }
    if (typeof options.page === "number" && Number.isInteger(options.page) && options.page > 0) {
      url.searchParams.set("page", String(options.page));
    }
    if (options.mode) {
      url.searchParams.set("mode", options.mode);
    }
    return url.toString();
  },

  getDefaultOpenView(): OpenViewMode {
    const v = String(getPref("defaultOpenView", "reader"));
    return v === "workspace" ? "workspace" : "reader";
  },

  setDefaultOpenView(view: OpenViewMode): void {
    setPref("defaultOpenView", view);
  },

  getTranslationViewMode(): TranslationViewMode {
    const v = String(getPref("translationViewMode", "layout"));
    return v === "text" ? "text" : "layout";
  },

  setTranslationViewMode(mode: TranslationViewMode): void {
    setPref("translationViewMode", mode);
  },

  getTranslationStyle(): TranslationStyle {
    const v = String(getPref("translationStyle", "academic"));
    if (v === "readable" || v === "literal") return v;
    return "academic";
  },

  setTranslationStyle(style: TranslationStyle): void {
    setPref("translationStyle", style);
  },

  getTranslationTargetLanguage(): string {
    return String(getPref("translationTargetLanguage", "zh-CN")).trim() || "zh-CN";
  },

  setTranslationTargetLanguage(lang: string): void {
    setPref("translationTargetLanguage", lang.trim() || "zh-CN");
  },

  getFolderMappingMode(): FolderMappingMode {
    const v = String(getPref("folderMappingMode", "auto"));
    return v === "root" ? "root" : "auto";
  },

  setFolderMappingMode(mode: FolderMappingMode): void {
    setPref("folderMappingMode", mode);
  },

  shouldPullKnowledgeCards(): boolean {
    return Boolean(getPref("pullKnowledgeCards", true));
  },

  setPullKnowledgeCards(enabled: boolean): void {
    setPref("pullKnowledgeCards", enabled);
  },

  shouldPullAnnotations(): boolean {
    return Boolean(getPref("pullAnnotations", true));
  },

  setPullAnnotations(enabled: boolean): void {
    setPref("pullAnnotations", enabled);
  },

  getNoteTag(): string {
    return String(getPref("noteTag", "ThinkLens")).trim();
  },

  setNoteTag(tag: string): void {
    setPref("noteTag", tag.trim());
  },

  shouldSyncReadingStatusTags(): boolean {
    return Boolean(getPref("syncReadingStatusTags", false));
  },

  setSyncReadingStatusTags(enabled: boolean): void {
    setPref("syncReadingStatusTags", enabled);
  },

  getLocalCallbackPort(): number {
    const n = Number(getPref("localCallbackPort", 23119));
    return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : 23119;
  },

  getCachedUser(serverOrigin?: string): UserInfo | null {
    const origin = serverOrigin ?? config.getServerOrigin();
    const raw = String(getPref("cachedUserJson", ""));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, UserInfo>;
      return parsed[origin] ?? null;
    } catch {
      return null;
    }
  },

  setCachedUser(user: UserInfo | null, serverOrigin?: string): void {
    const origin = serverOrigin ?? config.getServerOrigin();
    let map: Record<string, UserInfo> = {};
    const raw = String(getPref("cachedUserJson", ""));
    if (raw) {
      try {
        map = JSON.parse(raw) as Record<string, UserInfo>;
      } catch {
        map = {};
      }
    }
    if (user) {
      map[origin] = user;
    } else {
      delete map[origin];
    }
    setPref("cachedUserJson", JSON.stringify(map));
  },
};
