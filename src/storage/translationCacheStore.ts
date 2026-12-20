import type { CachedPageTranslation, TranslationStyle, TranslationViewMode } from "../types";
import { logger } from "../utils/logger";

export interface TranslationCacheStorage {
  readJson(relPath: string): Promise<string | null>;
  writeJson(relPath: string, content: string): Promise<void>;
  removeAll(): Promise<void>;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) || "default";
}

export function buildCacheRelativePath(params: {
  fileSha256: string;
  pageNumber: number;
  mode: TranslationViewMode;
  targetLanguage: string;
  style: TranslationStyle;
}): string {
  const sha = sanitizeSegment(params.fileSha256.toLowerCase());
  const lang = sanitizeSegment(params.targetLanguage);
  const style = sanitizeSegment(params.style);
  const mode = params.mode === "text" ? "text" : "layout";
  return `${sha}/p${params.pageNumber}_${lang}_${style}_${mode}.json`;
}

function createZoteroCacheStorage(): TranslationCacheStorage {
  const getRootDir = () => PathUtils.join(Zotero.DataDirectory.dir, "thinklens-cache");
  const resolvePath = (relPath: string) => {
    const parts = relPath.split("/").filter(Boolean);
    return PathUtils.join(getRootDir(), ...parts);
  };

  return {
    async readJson(relPath: string): Promise<string | null> {
      const fullPath = resolvePath(relPath);
      if (!(await IOUtils.exists(fullPath))) return null;
      return await IOUtils.readUTF8(fullPath);
    },
    async writeJson(relPath: string, content: string): Promise<void> {
      const fullPath = resolvePath(relPath);
      const parent = PathUtils.parent(fullPath);
      if (parent) {
        await IOUtils.makeDirectory(parent, { ignoreExisting: true, createAncestors: true });
      }
      const tmp = `${fullPath}.tmp`;
      await IOUtils.writeUTF8(tmp, content);
      await IOUtils.move(tmp, fullPath);
    },
    async removeAll(): Promise<void> {
      const root = getRootDir();
      if (await IOUtils.exists(root)) {
        await IOUtils.remove(root, { recursive: true, ignoreAbsent: true });
      }
    },
  };
}

/**
 * Local per-paper translation cache stored strictly on the user's computer
 * (`{Zotero.DataDirectory.dir}/thinklens-cache/{sha256}/`).
 * Re-visiting a translated page loads in ~0ms with ZERO requests to ThinkLens servers.
 */
export class TranslationCacheStore {
  private memory = new Map<string, CachedPageTranslation>();
  private storage: TranslationCacheStorage;

  constructor(storage?: TranslationCacheStorage) {
    this.storage = storage ?? createZoteroCacheStorage();
  }

  async get(params: {
    fileSha256: string;
    pageNumber: number;
    mode: TranslationViewMode;
    targetLanguage: string;
    style: TranslationStyle;
  }): Promise<CachedPageTranslation | null> {
    const rel = buildCacheRelativePath(params);
    const inMem = this.memory.get(rel);
    if (inMem) return inMem;

    try {
      const raw = await this.storage.readJson(rel);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedPageTranslation;
      if (parsed && parsed.schemaVersion === 1 && parsed.fileSha256 === params.fileSha256.toLowerCase()) {
        this.putInMemory(rel, parsed);
        return parsed;
      }
    } catch (err) {
      logger.debug("Failed to read local translation cache entry", err);
    }
    return null;
  }

  async set(entry: CachedPageTranslation): Promise<void> {
    const normalized: CachedPageTranslation = {
      ...entry,
      schemaVersion: 1,
      fileSha256: entry.fileSha256.toLowerCase(),
    };
    const rel = buildCacheRelativePath({
      fileSha256: normalized.fileSha256,
      pageNumber: normalized.pageNumber,
      mode: normalized.mode,
      targetLanguage: normalized.targetLanguage,
      style: normalized.style,
    });
    this.putInMemory(rel, normalized);
    try {
      await this.storage.writeJson(rel, JSON.stringify(normalized));
    } catch (err) {
      logger.warn("Failed to write local translation cache entry", err);
    }
  }

  async clearAll(): Promise<void> {
    this.memory.clear();
    await this.storage.removeAll();
  }

  private putInMemory(key: string, entry: CachedPageTranslation): void {
    if (this.memory.size >= 40) {
      const oldestKey = this.memory.keys().next().value;
      if (oldestKey) this.memory.delete(oldestKey);
    }
    this.memory.set(key, entry);
  }
}

export const translationCacheStore = new TranslationCacheStore();
