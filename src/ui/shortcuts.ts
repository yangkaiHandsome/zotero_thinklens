import { logger } from "../utils/logger";
import { openItemForLocalTranslation } from "./menus";

export class ShortcutsController {
  private handlers = new WeakMap<Window, (e: KeyboardEvent) => void>();

  attachToWindow(win: Window): void {
    if (this.handlers.has(win)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const accel = Zotero.isMac ? e.metaKey : e.ctrlKey;
      if (!accel || !e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "t") return;

      // Avoid hijacking text inputs / editors
      const target = e.target as HTMLElement | null;
      const tag = (target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) {
        return;
      }

      const pane = (win as any).ZoteroPane || Zotero.getActiveZoteroPane();
      const items: Zotero.Item[] = pane?.getSelectedItems?.() || [];
      if (!items.length) return;

      e.preventDefault();
      e.stopPropagation();
      logger.debug("Shortcut Accel+Shift+T triggered (local reader bilingual translation)");
      void openItemForLocalTranslation(items);
    };

    win.addEventListener("keydown", onKeyDown, true);
    this.handlers.set(win, onKeyDown);
  }

  detachFromWindow(win: Window): void {
    const fn = this.handlers.get(win);
    if (fn) {
      try {
        win.removeEventListener("keydown", fn, true);
      } catch {
        // Ignore
      }
      this.handlers.delete(win);
    }
  }

  detachAll(): void {
    try {
      for (const win of Zotero.getMainWindows()) {
        this.detachFromWindow(win as unknown as Window);
      }
    } catch {
      // Ignore
    }
  }
}

export const shortcutsController = new ShortcutsController();
