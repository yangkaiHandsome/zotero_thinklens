import { ADDON_ID, config } from "../config";
import { syncIndexStore } from "../storage/syncIndexStore";
import { logger } from "../utils/logger";

export function formatColumnStatus(record: {
  knowledgePageCount?: number;
  annotationCount?: number;
} | null): string {
  if (!record) return "";
  const cards = record.knowledgePageCount || 0;
  const anns = record.annotationCount || 0;
  if (cards > 0 && anns > 0) return `✓ ${cards}卡·${anns}注`;
  if (cards > 0) return `✓ ${cards}卡`;
  if (anns > 0) return `✓ ${anns}注`;
  return "✓ 已同步";
}

export class ItemTreeColumnController {
  private registeredKey: string | false = false;

  async register(): Promise<void> {
    if (this.registeredKey) return;
    try {
      const manager = (Zotero as any).ItemTreeManager;
      if (!manager || typeof manager.registerColumn !== "function") {
        logger.warn("Zotero.ItemTreeManager.registerColumn unavailable");
        return;
      }

      const key = await manager.registerColumn({
        dataKey: "thinklensStatus",
        label: "ThinkLens",
        pluginID: ADDON_ID,
        enabledTreeIDs: ["main"],
        flex: 0,
        width: "88",
        minWidth: 64,
        dataProvider: (item: Zotero.Item) => {
          // Strictly O(1) in-memory lookup — zero disk/SQLite IO
          if (!item || (!item.isRegularItem() && !item.isAttachment())) return "";
          const serverOrigin = config.getServerOrigin();
          const user = config.getCachedUser(serverOrigin);
          if (!user) return "";
          const rec = syncIndexStore.getForItem(serverOrigin, user.id, item.libraryID, item.key);
          return formatColumnStatus(rec);
        },
      });
      this.registeredKey = key || false;
    } catch (err) {
      logger.error("Failed to register ThinkLens ItemTree column", err);
    }
  }

  async unregister(): Promise<void> {
    if (!this.registeredKey) return;
    try {
      const manager = (Zotero as any).ItemTreeManager;
      if (manager && typeof manager.unregisterColumn === "function") {
        await manager.unregisterColumn(this.registeredKey);
      }
    } catch (err) {
      logger.warn("Failed to unregister ThinkLens ItemTree column", err);
    } finally {
      this.registeredKey = false;
    }
  }

  refreshItems(itemIds: number[]): void {
    if (!itemIds || itemIds.length === 0) return;
    try {
      Zotero.Notifier.trigger("refresh", "item", itemIds);
    } catch (err) {
      logger.debug("ItemTree refresh trigger failed", err);
    }
  }
}

export const itemTreeColumn = new ItemTreeColumnController();
