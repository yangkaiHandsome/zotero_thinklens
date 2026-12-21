import { config } from "../config";
import { base64UrlEncode, sha256Hex } from "../utils/crypto";
import { credentialStore } from "./credentialStore";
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


function currentIdentity() {
  const origin = config.getServerOrigin();
  const token = credentialStore.getCachedToken(origin);
  const userId = config.getCachedUser(origin)?.id;
  return token && userId ? { origin, userId, token } : null;
}

function decode(value: string) {
  const data = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(data, c => c.charCodeAt(0));
}

async function deriveSession(identity: NonNullable<ReturnType<typeof currentIdentity>>) {
  const encode = (s: string) => new TextEncoder().encode(s);
  const salt = encode(JSON.stringify(["thinklens-cache-v2", identity.origin, identity.userId]));
  const secret = await crypto.subtle.importKey("raw", encode(identity.token), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: encode("page") },
    secret, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
  const directory = await sha256Hex(JSON.stringify([identity.origin, identity.userId]));
  return { key, directory };
}

export class TranslationCacheStore {
  private memory = new Map<string, CachedPageTranslation>();
  #identity: ReturnType<typeof currentIdentity> = null;
  private session?: ReturnType<typeof deriveSession>;
  private generation = 0;
  private guestOrigin = "";

  constructor(
    private storage: TranslationCacheStorage = createZoteroCacheStorage(),
    private identify = currentIdentity,
  ) {}

  // Capture before a network request. A late response must never populate a new session.
  capture() {
    const next = this.identify();
    const guestOrigin = next ? "" : config.getServerOrigin();
    if (guestOrigin !== this.guestOrigin || next?.origin !== this.#identity?.origin || next?.userId !== this.#identity?.userId ||
        next?.token !== this.#identity?.token) {
      this.guestOrigin = guestOrigin;
      this.#identity = next ? { ...next } : null;
      this.memory.clear();
      this.session = undefined;
      this.generation++;
    }
    return this.generation;
  }

  async get(params: Parameters<typeof buildCacheRelativePath>[0]): Promise<CachedPageTranslation | null> {
    const generation = this.capture();
    if (!this.#identity) return this.memory.get(buildCacheRelativePath(params)) ?? null;
    try {
      const { key, directory } = await (this.session ??= deriveSession(this.#identity));
      if (generation !== this.capture()) return null;
      const rel = `v2/${directory}/${buildCacheRelativePath(params)}`;
      const hit = this.memory.get(rel);
      if (hit) return hit;
      const raw = await this.storage.readJson(rel);
      if (!raw) return null;
      const { iv, ciphertext } = JSON.parse(raw);
      const bytes = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decode(iv), additionalData: new TextEncoder().encode(rel) },
        key, decode(ciphertext),
      );
      const entry = JSON.parse(new TextDecoder().decode(bytes)) as CachedPageTranslation;
      if (generation !== this.capture() || entry.schemaVersion !== 1 ||
          entry.fileSha256 !== params.fileSha256.toLowerCase()) return null;
      this.putInMemory(rel, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async set(entry: CachedPageTranslation, generation = this.capture()): Promise<void> {
    if (generation !== this.capture()) return;
    if (!this.#identity) {
      // No account key exists during a trial. Never write guest pages to disk.
      this.putInMemory(buildCacheRelativePath(entry), entry);
      return;
    }
    try {
      const { key, directory } = await (this.session ??= deriveSession(this.#identity));
      const normalized = { ...entry, fileSha256: entry.fileSha256.toLowerCase() };
      const rel = `v2/${directory}/${buildCacheRelativePath(normalized)}`;
      const iv = new Uint8Array(12);
      crypto.getRandomValues(iv);
      const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(rel) },
        key, new TextEncoder().encode(JSON.stringify(normalized)),
      );
      if (generation !== this.capture()) return;
      this.putInMemory(rel, normalized);
      await this.storage.writeJson(rel, JSON.stringify({
        iv: base64UrlEncode(iv), ciphertext: base64UrlEncode(new Uint8Array(encrypted)),
      }));
    } catch {
      logger.warn("Could not save encrypted translation cache");
    }
  }

  async clearAll(): Promise<void> {
    this.generation++;
    this.session = undefined;
    this.#identity = null;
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
