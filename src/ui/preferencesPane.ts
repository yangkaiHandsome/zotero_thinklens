import { trialHint } from "../auth/pageTrial";
import { authService, type AuthStateSnapshot } from "../auth/authService";
import { ADDON_ID, config, PLUGIN_VERSION } from "../config";
import { translationCacheStore } from "../storage/translationCacheStore";
import { reconcileCloudMappings } from "../sync/indexReconciler";
import type { TranslationStyle } from "../types";
import { logger } from "../utils/logger";
import { getZoteroVersion, openExternalUrl, promptConfirm } from "../utils/zoteroCompat";
import { itemTreeColumn } from "./itemTreeColumn";

function tierLabel(tier?: string): string {
  if (tier === "pro") return "Pro 会员";
  if (tier === "plus") return "Plus 会员";
  return "免费版";
}

function copyTextToClipboard(text: string): boolean {
  try {
    const classes = Components.classes as Record<string, any>;
    const interfaces = Components.interfaces as Record<string, any>;
    const helper = classes["@mozilla.org/widget/clipboardhelper;1"].getService(
      interfaces.nsIClipboardHelper,
    );
    helper.copyString(text);
    return true;
  } catch (err) {
    logger.warn("Clipboard copy failed", err);
    return false;
  }
}

export class PreferencesPaneController {
  private registeredPaneID: string | null = null;

  async register(): Promise<void> {
    if (this.registeredPaneID) return;
    try {
      const paneID = await Zotero.PreferencePanes.register({
        pluginID: ADDON_ID,
        id: "thinklens-prefpane",
        label: "ThinkLens",
        src: "content/preferences.xhtml",
        stylesheets: ["content/preferences.css"],
        image: "content/icons/logo-48.png",
      });
      this.registeredPaneID = paneID || "thinklens-prefpane";
    } catch (err) {
      logger.error("Failed to register ThinkLens preferences pane", err);
    }
  }

  unregister(): void {
    if (!this.registeredPaneID) return;
    try {
      Zotero.PreferencePanes.unregister(this.registeredPaneID);
    } catch (err) {
      logger.warn("Failed to unregister ThinkLens preferences pane", err);
    } finally {
      this.registeredPaneID = null;
    }
  }

  openPreferences(): void {
    try {
      const win = Zotero.getMainWindow() as any;
      if (typeof win?.ZoteroPane?.openPreferences === "function") {
        win.ZoteroPane.openPreferences("thinklens-prefpane");
        return;
      }
      if (typeof (Zotero as any).Utilities?.Internal?.openPreferences === "function") {
        (Zotero as any).Utilities.Internal.openPreferences("thinklens-prefpane");
      }
    } catch (err) {
      logger.warn("Failed to open ThinkLens preferences pane", err);
    }
  }

  onLoad(win: Window): void {
    const doc = win.document;
    const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
      doc.getElementById(id) as T | null;

    const nameEl = $("thinklens-account-name");
    const metaEl = $("thinklens-account-meta");
    const tierEl = $("thinklens-account-tier");
    const quotaWrap = $("thinklens-quota-wrap");
    const quotaLabel = $("thinklens-quota-label");
    const quotaBar = $("thinklens-quota-bar");
    const pairingBanner = $("thinklens-pairing-banner");
    const pairingText = $("thinklens-pairing-text");
    const btnCancelPairing = $<HTMLButtonElement>("thinklens-btn-cancel-pairing");

    const btnConnect = $<HTMLButtonElement>("thinklens-btn-connect");
    const btnManualToggle = $<HTMLButtonElement>("thinklens-btn-manual-toggle");
    const btnRefresh = $<HTMLButtonElement>("thinklens-btn-refresh");
    const btnUpgrade = $<HTMLButtonElement>("thinklens-btn-upgrade");
    const btnDisconnect = $<HTMLButtonElement>("thinklens-btn-disconnect");
    const manualPanel = $("thinklens-manual-panel");
    const manualInput = $<HTMLInputElement>("thinklens-manual-token");
    const btnManualSubmit = $<HTMLButtonElement>("thinklens-btn-manual-submit");
    const accountFeedback = $("thinklens-account-feedback");

    const translationModeSelect = $<HTMLSelectElement>("thinklens-pref-translation-mode-select");
    const translationStyleSelect = $<HTMLSelectElement>("thinklens-pref-translation-style-select");
    const translationLangSelect = $<HTMLSelectElement>("thinklens-pref-translation-lang-select");
    const btnClearCache = $<HTMLButtonElement>("thinklens-btn-clear-cache");
    const cacheFeedback = $("thinklens-cache-feedback");

    const defaultViewSelect = $<HTMLSelectElement>("thinklens-pref-default-view-select");
    const folderModeSelect = $<HTMLSelectElement>("thinklens-pref-folder-mode-select");
    const pullCardsCb = $<any>("thinklens-pref-pull-cards-cb");
    const pullAnnsCb = $<any>("thinklens-pref-pull-annotations-cb");
    const noteTagInput = $<HTMLInputElement>("thinklens-pref-note-tag-input");
    const syncStatusTagsCb = $<any>("thinklens-pref-sync-status-tags-cb");

    const serverUrlInput = $<HTMLInputElement>("thinklens-pref-server-url-input");
    const btnSaveServer = $<HTMLButtonElement>("thinklens-btn-save-server");
    const btnReconcile = $<HTMLButtonElement>("thinklens-btn-reconcile");
    const btnExportLog = $<HTMLButtonElement>("thinklens-btn-export-log");
    const advFeedback = $("thinklens-advanced-feedback");

    const setFeedback = (el: HTMLElement | null, msg: string | null, isError = false) => {
      if (!el) return;
      if (!msg) {
        el.hidden = true;
        el.textContent = "";
        el.removeAttribute("data-kind");
        return;
      }
      el.hidden = false;
      el.textContent = msg;
      if (isError) el.setAttribute("data-kind", "error");
      else el.removeAttribute("data-kind");
    };

    const renderAuthState = (snap: AuthStateSnapshot) => {
      if (snap.connected && snap.user) {
        if (nameEl)
          nameEl.textContent = snap.user.display_name || snap.user.username || "ThinkLens 用户";
        if (metaEl) metaEl.textContent = `已连接到 ${snap.serverOrigin}`;
        if (tierEl) {
          tierEl.hidden = false;
          tierEl.textContent = tierLabel(snap.user.subscription_tier);
        }
        if (quotaWrap && quotaLabel && quotaBar) {
          const limit = snap.user.credits_limit ?? 10000;
          const remaining =
            snap.user.credits_remaining ?? Math.max(0, limit - (snap.user.credits_used || 0));
          const pct =
            limit > 0 ? Math.max(0, Math.min(100, Math.round((remaining / limit) * 100))) : 100;
          quotaWrap.hidden = false;
          quotaLabel.textContent = `${pct}%`;
          quotaBar.style.width = `${pct}%`;
        }
        if (btnConnect) btnConnect.hidden = true;
        if (btnManualToggle) btnManualToggle.hidden = true;
        if (manualPanel) manualPanel.hidden = true;
        if (btnRefresh) btnRefresh.hidden = false;
        if (btnUpgrade) btnUpgrade.hidden = snap.user.subscription_tier === "pro";
        if (btnDisconnect) btnDisconnect.hidden = false;
      } else {
        if (nameEl) nameEl.textContent = "未连接 ThinkLens 账号";
        if (metaEl) metaEl.textContent = `${trialHint()} 服务地址：${snap.serverOrigin}`;
        if (tierEl) tierEl.hidden = true;
        if (quotaWrap) quotaWrap.hidden = true;
        if (btnConnect) btnConnect.hidden = false;
        if (btnManualToggle) btnManualToggle.hidden = false;
        if (btnRefresh) btnRefresh.hidden = true;
        if (btnUpgrade) btnUpgrade.hidden = true;
        if (btnDisconnect) btnDisconnect.hidden = true;
      }

      if (pairingBanner && pairingText) {
        if (!snap.connected && snap.pairing.active && snap.pairing.userCode) {
          pairingBanner.hidden = false;
          pairingText.textContent = `等待浏览器确认授权 · 配对码：${snap.pairing.userCode}`;
        } else {
          pairingBanner.hidden = true;
          pairingText.textContent = "";
        }
      }
    };

    // Initial form values
    if (translationModeSelect) translationModeSelect.value = config.getTranslationViewMode();
    if (translationStyleSelect) translationStyleSelect.value = config.getTranslationStyle();
    if (translationLangSelect) translationLangSelect.value = config.getTranslationTargetLanguage();
    if (defaultViewSelect) defaultViewSelect.value = config.getDefaultOpenView();
    if (folderModeSelect) folderModeSelect.value = config.getFolderMappingMode();
    if (pullCardsCb) pullCardsCb.checked = config.shouldPullKnowledgeCards();
    if (pullAnnsCb) pullAnnsCb.checked = config.shouldPullAnnotations();
    if (noteTagInput) noteTagInput.value = config.getNoteTag();
    if (syncStatusTagsCb) syncStatusTagsCb.checked = config.shouldSyncReadingStatusTags();
    if (serverUrlInput) serverUrlInput.value = config.getServerOrigin();

    renderAuthState(authService.getSnapshot());
    const unsubscribe = authService.subscribe(renderAuthState);
    win.addEventListener("unload", () => unsubscribe(), { once: true });

    // Account actions
    btnConnect?.addEventListener("click", async () => {
      setFeedback(accountFeedback, "正在打开浏览器进行配对授权…");
      try {
        const user = await authService.connectWithDevicePairing((msg) => {
          setFeedback(accountFeedback, msg);
        });
        setFeedback(
          accountFeedback,
          `连接成功！欢迎回来，${user.display_name || "ThinkLens 用户"}。`,
        );
      } catch (err: any) {
        setFeedback(
          accountFeedback,
          err?.message || "连接失败，请稍后重试或使用手动绑定令牌。",
          true,
        );
      }
    });

    btnCancelPairing?.addEventListener("click", () => {
      authService.cancelPairing();
      setFeedback(accountFeedback, "已取消等待浏览器授权。");
    });

    btnManualToggle?.addEventListener("click", () => {
      if (manualPanel) manualPanel.hidden = !manualPanel.hidden;
    });

    btnManualSubmit?.addEventListener("click", async () => {
      const token = manualInput?.value.trim() || "";
      setFeedback(accountFeedback, "正在验证绑定令牌…");
      try {
        const user = await authService.connectWithManualToken(token);
        if (manualInput) manualInput.value = "";
        setFeedback(accountFeedback, `绑定成功：${user.display_name || "ThinkLens 用户"}。`);
      } catch (err: any) {
        setFeedback(
          accountFeedback,
          err?.message || "令牌验证失败，请确认令牌未过期且服务地址正确。",
          true,
        );
      }
    });

    btnRefresh?.addEventListener("click", async () => {
      setFeedback(accountFeedback, "正在刷新账号状态…");
      try {
        await authService.refreshUserStatus();
        setFeedback(accountFeedback, "账号状态与额度已刷新。");
      } catch (err: any) {
        setFeedback(accountFeedback, err?.message || "刷新失败。", true);
      }
    });

    btnUpgrade?.addEventListener("click", () => {
      openExternalUrl(config.getWebUrl("/projects"));
    });

    btnDisconnect?.addEventListener("click", async () => {
      const ok = promptConfirm(
        "断开 ThinkLens 连接",
        "断开后将尝试吊销本机令牌。旧译文缓存将无法用新令牌读取，已有笔记会保留。确认断开？",
      );
      if (!ok) return;
      await authService.disconnect();
      setFeedback(accountFeedback, "已安全断开连接并吊销令牌。");
    });

    // Local translation preference bindings
    translationModeSelect?.addEventListener("change", () => {
      config.setTranslationViewMode(translationModeSelect.value === "text" ? "text" : "layout");
    });
    translationStyleSelect?.addEventListener("change", () => {
      config.setTranslationStyle(translationStyleSelect.value as TranslationStyle);
    });
    translationLangSelect?.addEventListener("change", () => {
      config.setTranslationTargetLanguage(translationLangSelect.value);
    });
    btnClearCache?.addEventListener("click", async () => {
      const ok = promptConfirm(
        "清空本地译文缓存",
        "将删除本机 thinklens-cache 目录中的已翻译页面缓存（不会删除您的 PDF 文献或 Zotero 笔记）。确认清空？",
      );
      if (!ok) return;
      try {
        await translationCacheStore.clearAll();
        setFeedback(cacheFeedback, "已清空本地译文缓存。");
      } catch (err: any) {
        setFeedback(cacheFeedback, err?.message || "清空缓存失败。", true);
      }
    });

    // Optional web send & pull-back preference bindings
    defaultViewSelect?.addEventListener("change", () => {
      config.setDefaultOpenView(defaultViewSelect.value === "reader" ? "reader" : "workspace");
    });
    folderModeSelect?.addEventListener("change", () => {
      config.setFolderMappingMode(folderModeSelect.value === "root" ? "root" : "auto");
    });
    pullCardsCb?.addEventListener("command", () => {
      config.setPullKnowledgeCards(Boolean(pullCardsCb.checked));
    });
    pullAnnsCb?.addEventListener("command", () => {
      config.setPullAnnotations(Boolean(pullAnnsCb.checked));
    });
    noteTagInput?.addEventListener("change", () => {
      config.setNoteTag(noteTagInput.value);
    });
    syncStatusTagsCb?.addEventListener("command", () => {
      config.setSyncReadingStatusTags(Boolean(syncStatusTagsCb.checked));
    });

    // Advanced actions
    btnSaveServer?.addEventListener("click", async () => {
      const raw = serverUrlInput?.value.trim() || "";
      try {
        const nextOrigin = await authService.switchServerOrigin(raw);
        if (serverUrlInput) serverUrlInput.value = nextOrigin;
        setFeedback(advFeedback, `服务端地址已切换为 ${nextOrigin}（已自动隔离该环境凭证）。`);
      } catch (err) {
        setFeedback(advFeedback, err instanceof Error ? err.message : "切换服务端失败", true);
      }
    });

    btnReconcile?.addEventListener("click", async () => {
      setFeedback(advFeedback, "正在从 ThinkLens 云端重建关联索引，请稍候…");
      try {
        const res = await reconcileCloudMappings();
        itemTreeColumn.refreshItems(res.refreshedItemIds);
        setFeedback(
          advFeedback,
          `索引重建完成：扫描云端 ${res.remoteProjects} 篇，绑定匹配 ${res.matchedByBinding} 篇，文件指纹认领 ${res.matchedByHash} 篇。`,
        );
      } catch (err: any) {
        setFeedback(advFeedback, err?.message || "重建索引失败。", true);
      }
    });

    btnExportLog?.addEventListener("click", () => {
      const diag = logger.exportDiagnostics({
        PluginVersion: PLUGIN_VERSION,
        ZoteroVersion: getZoteroVersion(),
        ServerOrigin: config.getServerOrigin(),
        Connected: authService.getSnapshot().connected,
      });
      if (copyTextToClipboard(diag)) {
        setFeedback(advFeedback, "已将脱敏诊断日志复制到剪贴板（已自动抹除令牌与本地用户名）。");
      } else {
        setFeedback(advFeedback, "复制失败，请查看 Zotero 调试输出。", true);
      }
    });
  }
}

export const preferencesPane = new PreferencesPaneController();
