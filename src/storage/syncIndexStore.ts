import { DEFAULT_ATTACHMENT_PLACEHOLDER } from "../config";
import type { SyncIndexFile, SyncIndexRecord } from "../types";
import { logger } from "../utils/logger";

export interface SyncIndexPersistence {
  readText(): Promise<string | null>;
  writeTextAtomic(content: string): Promise<void>;
}

export function buildRecordKey(params: {
  serverOrigin: string;
  userId: string;
  libraryKey: string;
  itemKey: string;
  attachmentKey?: string;
}): string {
  const att = (params.attachmentKey || "").trim() || DEFAULT_ATTACHMENT_PLACEHOLDER;
  return `${params.serverOrigin}|${params.userId}|${params.libraryKey}|${params.itemKey}|${att}`;
}

function buildItemLookupKey(serverOrigin: string, userId: string, libraryID: number, itemKey: string): string {
  return `${serverOrigin}|${userId}|${libraryID}:${itemKey}`;
}

function createZoteroFilePersistence(): SyncIndexPersistence {
  const getPaths = () => {
    const dir = Zotero.DataDirectory.dir;
    const mainPath = PathUtils.join(dir, "thinklens-sync-index.json");
    const tmpPath = PathUtils.join(dir, "thinklens-sync-index.json.tmp");
    return { mainPath, tmpPath };
  };

  return {
    async readText(): Promise<string | null> {
      const { mainPath } = getPaths();
      if (!(await IOUtils.exists(mainPath))) return null;
      return await IOUtils.readUTF8(mainPath);
    },
    async writeTextAtomic(content: string): Promise<void> {
      const { mainPath, tmpPath } = getPaths();
      await IOUtils.writeUTF8(tmpPath, content);
      await IOUtils.move(tmpPath, mainPath);
    },
  };
}

/**
 * In-memory O(1) indexed sync store backed by an atomically written JSON file.
 * Safe for synchronous high-frequency calls from `ItemTreeManager.registerColumn`.
 */
export class SyncIndexStore {
  private records = new Map<string, SyncIndexRecord>();
  // Secondary O(1) index: (serverOrigin, userId, libraryID, itemKey) -> primary record
  private byItemKey = new Map<string, SyncIndexRecord[]>();
  private persistence: SyncIndexPersistence;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private loaded = false;

  constructor(persistence?: SyncIndexPersistence) {
    this.persistence = persistence ?? createZoteroFilePersistence();
  }

  async load(): Promise<void> {
    this.records.clear();
    this.byItemKey.clear();
    try {
      const raw = await this.persistence.readText();
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SyncIndexFile>;
        if (parsed && parsed.records && typeof parsed.records === "object") {
          for (const [key, rec] of Object.entries(parsed.records)) {
            if (rec && typeof rec === "object" && rec.projectId && rec.itemKey) {
              this.records.set(key, rec);
            }
          }
          this.rebuildSecondaryIndex();
        }
      }
    } catch (err) {
      logger.warn("Failed to load thinklens-sync-index.json; starting with empty index", err);
    }
    this.loaded = true;
  }

  private rebuildSecondaryIndex(): void {
    this.byItemKey.clear();
    for (const rec of this.records.values()) {
      const ik = buildItemLookupKey(rec.serverOrigin, rec.userId, rec.libraryID, rec.itemKey);
      const list = this.byItemKey.get(ik);
      if (list) {
        list.push(rec);
      } else {
        this.byItemKey.set(ik, [rec]);
      }
    }
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  getExact(params: {
    serverOrigin: string;
    userId: string;
    libraryKey: string;
    itemKey: string;
    attachmentKey?: string;
  }): SyncIndexRecord | null {
    return this.records.get(buildRecordKey(params)) ?? null;
  }

  /**
   * O(1) synchronous lookup for ItemTreeManager column rendering and ItemPane display.
   */
  getForItem(serverOrigin: string, userId: string, libraryID: number, itemKey: string): SyncIndexRecord | null {
    const list = this.byItemKey.get(buildItemLookupKey(serverOrigin, userId, libraryID, itemKey));
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];
    // Prefer the most recently synced/pulled record
    return [...list].sort((a, b) => (b.lastSyncedAt || "").localeCompare(a.lastSyncedAt || ""))[0];
  }

  getAllForItem(serverOrigin: string, userId: string, libraryID: number, itemKey: string): SyncIndexRecord[] {
    return [...(this.byItemKey.get(buildItemLookupKey(serverOrigin, userId, libraryID, itemKey)) ?? [])];
  }

  getAllForContext(serverOrigin: string, userId: string): SyncIndexRecord[] {
    const out: SyncIndexRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.serverOrigin === serverOrigin && rec.userId === userId) {
        out.push(rec);
      }
    }
    return out;
  }

  upsert(record: SyncIndexRecord): void {
    const key = buildRecordKey({
      serverOrigin: record.serverOrigin,
      userId: record.userId,
      libraryKey: record.libraryKey,
      itemKey: record.itemKey,
      attachmentKey: record.attachmentKey,
    });
    const normalized: SyncIndexRecord = {
      ...record,
      attachmentKey: (record.attachmentKey || "").trim() || DEFAULT_ATTACHMENT_PLACEHOLDER,
    };
    this.records.set(key, normalized);
    this.rebuildSecondaryIndex();
    this.scheduleFlush();
  }

  removeExact(params: {
    serverOrigin: string;
    userId: string;
    libraryKey: string;
    itemKey: string;
    attachmentKey?: string;
  }): boolean {
    const deleted = this.records.delete(buildRecordKey(params));
    if (deleted) {
      this.rebuildSecondaryIndex();
      this.scheduleFlush();
    }
    return deleted;
  }

  removeAllForItem(serverOrigin: string, userId: string, libraryID: number, itemKey: string): number {
    let removed = 0;
    for (const [key, rec] of this.records.entries()) {
      if (
        rec.serverOrigin === serverOrigin &&
        rec.userId === userId &&
        rec.libraryID === libraryID &&
        rec.itemKey === itemKey
      ) {
        this.records.delete(key);
        removed++;
      }
    }
    if (removed > 0) {
      this.rebuildSecondaryIndex();
      this.scheduleFlush();
    }
    return removed;
  }

  private scheduleFlush(): void {
    this.dirty = true;
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushNow();
    }, 350);
  }

  async flushNow(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;

    const payload: SyncIndexFile = {
      schemaVersion: 1,
      records: Object.fromEntries(this.records.entries()),
    };
    try {
      await this.persistence.writeTextAtomic(JSON.stringify(payload, null, 2));
    } catch (err) {
      this.dirty = true;
      logger.error("Failed to flush thinklens-sync-index.json", err);
    }
  }
}

export const syncIndexStore = new SyncIndexStore();
