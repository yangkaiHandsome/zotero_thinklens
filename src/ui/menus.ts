import { ADDON_ID, config } from "../config";
import { pullNotesForItems } from "../sync/pullFromThinkLens";
import { sendItemsToThinkLens, type SendHooks } from "../sync/sendToThinkLens";
import { logger } from "../utils/logger";
import { openPdfInZoteroReader } from "./itemPaneSection";
import { showToast } from "./notifier";

const ICON_LIGHT = "chrome://thinklens/content/icons/icon-16-light.svg";
const ICON_DARK = "chrome://thinklens/content/icons/icon-16-dark.svg";
const LEGACY_CLASS = "thinklens-zotero7-menu-node";

export async function openItemForLocalTranslation(items: Zotero.Item[]): Promise<void> {
  const validItems = items.filter((it) => it && (it.isRegularItem() || it.isAttachment()));
  if (validItems.length === 0) {
    showToast("ThinkLens", "请先选择一篇包含 PDF 附件的文献。");
    return;
  }
  if (validItems.length > 1) {
    showToast("ThinkLens", "已为您打开第一篇文献进行本地对照翻译（不上传整篇 PDF）。");
  }
  const opened = await openPdfInZoteroReader(validItems[0]);
  if (!opened) {
    showToast("ThinkLens", "该文献没有可打开的本地 PDF 附件，请先在 Zotero 中下载附件。");
  }
}

export class MenusController {
  private registeredMenuIds: string[] = [];
  private injectedWindows = new WeakSet<Window>();
  private hooks: SendHooks = {};

  setHooks(hooks: SendHooks): void {
    this.hooks = hooks;
  }

  private hasMenuManager(): boolean {
    try {
      return Boolean((Zotero as any).MenuManager?.registerMenu);
    } catch {
      return false;
    }
  }

  private getSelectedItemsFromContext(win?: Window): Zotero.Item[] {
    try {
      const pane = (win as any)?.ZoteroPane || Zotero.getActiveZoteroPane();
      return (pane?.getSelectedItems?.() || []).filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Zotero 8/9/10 official declarative MenuManager registration (called once on startup).
   * Note: Collection bulk-upload menu is intentionally omitted so Zotero stays the
   * user's local library manager and ThinkLens focuses on stateless bilingual translation.
   */
  registerDeclarativeMenus(): void {
    if (!this.hasMenuManager() || this.registeredMenuIds.length > 0) return;
    const manager = (Zotero as any).MenuManager;

    try {
      const itemMenuId = manager.registerMenu({
        menuID: "thinklens-item-context-menu",
        pluginID: ADDON_ID,
        target: "main/library/item",
        menus: [
          {
            menuType: "menuitem",
            l10nID: "thinklens-menu-local-translate",
            icon: ICON_LIGHT,
            darkIcon: ICON_DARK,
            onCommand: (_event: Event, context: any) => {
              const items =
                Array.isArray(context?.items) && context.items.length > 0
                  ? context.items
                  : this.getSelectedItemsFromContext();
              void openItemForLocalTranslation(items);
            },
          },
          {
            menuType: "menuitem",
            l10nID: "thinklens-menu-send-web",
            icon: ICON_LIGHT,
            darkIcon: ICON_DARK,
            onCommand: (_event: Event, context: any) => {
              const items =
                Array.isArray(context?.items) && context.items.length > 0
                  ? context.items
                  : this.getSelectedItemsFromContext();
              void sendItemsToThinkLens(items, config.getDefaultOpenView(), this.hooks);
            },
          },
          {
            menuType: "menuitem",
            l10nID: "thinklens-menu-pull-notes",
            onCommand: (_event: Event, context: any) => {
              const items =
                Array.isArray(context?.items) && context.items.length > 0
                  ? context.items
                  : this.getSelectedItemsFromContext();
              void pullNotesForItems(items, this.hooks);
            },
          },
        ],
      });
      if (itemMenuId) this.registeredMenuIds.push(itemMenuId);
    } catch (err) {
      logger.error("Failed to register Zotero.MenuManager menus", err);
    }
  }

  /**
   * Zotero 7 fallback: injects clean DOM menu items into `#zotero-itemmenu`.
   * Automatically skipped on Zotero 8/9/10 where MenuManager is active.
   */
  attachToWindow(win: Window): void {
    try {
      (win as any).MozXULElement?.insertFTLIfNeeded?.("thinklens.ftl");
    } catch {
      // Ignore
    }

    if (this.hasMenuManager() || this.injectedWindows.has(win)) return;
    const doc = win.document;
    const itemMenu = doc.getElementById("zotero-itemmenu");

    const createXul = (tag: string) =>
      typeof (doc as any).createXULElement === "function"
        ? (doc as any).createXULElement(tag)
        : doc.createElement(tag);

    if (itemMenu) {
      const sep = createXul("menuseparator");
      sep.classList.add(LEGACY_CLASS);
      itemMenu.appendChild(sep);

      const entries: Array<{ id: string; label: string; handler: () => void }> = [
        {
          id: "thinklens-z7-local-translate",
          label: "用 ThinkLens 对照翻译（本地阅读，不上传整篇）",
          handler: () => void openItemForLocalTranslation(this.getSelectedItemsFromContext(win)),
        },
        {
          id: "thinklens-z7-send-web",
          label: "发送到 ThinkLens 网页端深度精读",
          handler: () =>
            void sendItemsToThinkLens(
              this.getSelectedItemsFromContext(win),
              config.getDefaultOpenView(),
              this.hooks,
            ),
        },
        {
          id: "thinklens-z7-pull-notes",
          label: "从 ThinkLens 拉取知识卡片与批注",
          handler: () => void pullNotesForItems(this.getSelectedItemsFromContext(win), this.hooks),
        },
      ];

      for (const entry of entries) {
        const mi = createXul("menuitem");
        mi.id = entry.id;
        mi.classList.add(LEGACY_CLASS);
        mi.setAttribute("label", entry.label);
        mi.addEventListener("command", entry.handler);
        itemMenu.appendChild(mi);
      }
    }

    this.injectedWindows.add(win);
  }

  detachFromWindow(win: Window): void {
    try {
      const nodes = win.document.querySelectorAll(`.${LEGACY_CLASS}`);
      nodes.forEach((n) => n.remove());
    } catch {
      // Ignore
    }
    this.injectedWindows.delete(win);
  }

  unregisterAll(): void {
    if (this.hasMenuManager() && this.registeredMenuIds.length > 0) {
      const manager = (Zotero as any).MenuManager;
      for (const id of this.registeredMenuIds) {
        try {
          manager.unregisterMenu(id);
        } catch (err) {
          logger.warn(`Failed to unregister menu ${id}`, err);
        }
      }
      this.registeredMenuIds = [];
    }

    try {
      for (const win of Zotero.getMainWindows()) {
        this.detachFromWindow(win as unknown as Window);
      }
    } catch {
      // Ignore
    }
  }
}

export const menusController = new MenusController();
