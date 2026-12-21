import { apiClient } from "./api/client";
import { authService } from "./auth/authService";
import { ADDON_ID, PLUGIN_VERSION } from "./config";
import { credentialStore } from "./storage/credentialStore";
import { syncIndexStore } from "./storage/syncIndexStore";
import { translationCacheStore } from "./storage/translationCacheStore";
import { reconcileCloudMappings } from "./sync/indexReconciler";
import { pullNotesForItems } from "./sync/pullFromThinkLens";
import { sendItemsToThinkLens, type SendHooks } from "./sync/sendToThinkLens";
import { itemPaneSection, openPdfInZoteroReader } from "./ui/itemPaneSection";
import { itemTreeColumn } from "./ui/itemTreeColumn";
import { menusController } from "./ui/menus";
import { handleUserFacingError, showToast } from "./ui/notifier";
import { preferencesPane } from "./ui/preferencesPane";
import { readerSplitView } from "./ui/readerSplitView";
import { readerTranslator } from "./ui/readerTranslator";
import { shortcutsController } from "./ui/shortcuts";
import { promptConfirm } from "./utils/zoteroCompat";
import { logger } from "./utils/logger";

export interface StartupParams {
  id: string;
  version: string;
  rootURI: string;
}

export class ThinkLensAddon {
  id = ADDON_ID;
  version = PLUGIN_VERSION;
  rootURI = "";
  private upgradeHintShown = false;
  private unsubscribeAuth: (() => void) | null = null;

  readonly authService = authService;
  readonly preferencesPane = preferencesPane;
  readonly syncIndexStore = syncIndexStore;
  readonly translationCacheStore = translationCacheStore;

  private getSendHooks(): SendHooks {
    return {
      onIndexChanged: (itemIds) => {
        itemTreeColumn.refreshItems(itemIds);
      },
      onReconnect: () => {
        void this.startInteractiveConnect();
      },
      onOpenSettings: () => {
        preferencesPane.openPreferences();
      },
    };
  }

  async startInteractiveConnect(): Promise<void> {
    try {
      const user = await authService.connectWithDevicePairing((msg) => {
        showToast("ThinkLens 授权", msg, 5000);
      });
      showToast("ThinkLens 已连接", `欢迎，${user.display_name || "ThinkLens 用户"}！`);
    } catch (err) {
      handleUserFacingError(err, this.getSendHooks());
    }
  }

  readonly hooks = {
    onStartup: async (params: StartupParams): Promise<void> => {
      this.id = params.id || ADDON_ID;
      this.version = params.version || PLUGIN_VERSION;
      this.rootURI = params.rootURI || "";

      logger.info(`Starting ThinkLens for Zotero v${this.version}`);

      apiClient.setCallbacks({
        onAuthInvalid: () => {
          void authService.handleUnauthorized();
        },
        onUpgradeHint: (minVersion) => {
          if (this.upgradeHintShown) return;
          this.upgradeHintShown = true;
          showToast(
            "ThinkLens 插件更新提示",
            `建议升级至 v${minVersion} 及以上版本以获得完整兼容支持。`,
            6000,
          );
        },
      });

      await credentialStore.init();
      await syncIndexStore.load();
      await authService.init();

      const hooks = this.getSendHooks();
      menusController.setHooks(hooks);
      itemPaneSection.setHooks(hooks);
      readerSplitView.setHooks(hooks);
      readerTranslator.setCallbacks({
        onOpenPanel: () => {
          itemPaneSection.refreshActiveReaderPanel();
        },
      });
      this.unsubscribeAuth = authService.subscribe(() => {
        translationCacheStore.capture();
        readerSplitView.refreshAll();
        itemPaneSection.refreshActivePanels();
      });

      menusController.registerDeclarativeMenus();
      readerTranslator.register();
      await itemTreeColumn.register();
      itemPaneSection.register();
      await preferencesPane.register();

      // Legacy pages have no owner information and cannot be migrated safely.
      try {
        const root = PathUtils.join(Zotero.DataDirectory.dir, "thinklens-cache");
        if (await IOUtils.exists(root)) {
          const old = (await IOUtils.getChildren(root)).filter(path =>
            /^[a-f0-9]{64}$/.test(PathUtils.filename(path)));
          if (old.length && promptConfirm("清理旧版明文译文缓存",
            "旧版缓存未加密，新版不会读取。是否删除旧版缓存？保留原 PDF、笔记和新版缓存。取消后旧文件仍在磁盘上，下次启动会再次提醒。")) {
            for (const path of old) await IOUtils.remove(path, { recursive: true, ignoreAbsent: true });
          }
        }
      } catch {
        logger.warn("Unable to check or remove legacy translation caches");
      }

      // Attach to any already-open main windows (e.g. plugin enabled after startup)
      try {
        for (const win of Zotero.getMainWindows()) {
          this.hooks.onMainWindowLoad(win as unknown as Window);
        }
      } catch (err) {
        logger.debug("No existing main windows on startup", err);
      }
    },

    onMainWindowLoad: (win: Window): void => {
      if (!win) return;
      menusController.attachToWindow(win);
      shortcutsController.attachToWindow(win);
    },

    onMainWindowUnload: (win: Window): void => {
      if (!win) return;
      menusController.detachFromWindow(win);
      shortcutsController.detachFromWindow(win);
    },

    onShutdown: async (): Promise<void> => {
      logger.info("Shutting down ThinkLens for Zotero");
      this.unsubscribeAuth?.();
      this.unsubscribeAuth = null;
      authService.shutdown();
      readerSplitView.destroyAll();
      readerTranslator.unregister();
      menusController.unregisterAll();
      shortcutsController.detachAll();
      itemPaneSection.unregister();
      await itemTreeColumn.unregister();
      preferencesPane.unregister();
      await syncIndexStore.flushNow();
    },
  };

  // Convenience API exposed on Zotero.ThinkLens for debugging/preferences
  readonly actions = {
    openLocalTranslate: (item: Zotero.Item) => openPdfInZoteroReader(item),
    sendItems: (items: Zotero.Item[], mode: "reader" | "workspace" | "sync_only") =>
      sendItemsToThinkLens(items, mode, this.getSendHooks()),
    pullNotes: (items: Zotero.Item[]) => pullNotesForItems(items, this.getSendHooks()),
    reconcile: () => reconcileCloudMappings(),
    clearTranslationCache: () => translationCacheStore.clearAll(),
  };
}
