import { describe, expect, it, vi } from "vitest";
import {
  buildCacheRelativePath,
  TranslationCacheStore,
  type TranslationCacheStorage,
} from "../src/storage/translationCacheStore";
import type { CachedPageTranslation } from "../src/types";

function createMemoryCacheStorage(): TranslationCacheStorage & {
  files: Map<string, string>;
  readSpy: ReturnType<typeof vi.fn>;
} {
  const files = new Map<string, string>();
  const readSpy = vi.fn(async (relPath: string) => files.get(relPath) ?? null);
  return {
    files,
    readSpy,
    readJson: readSpy,
    async writeJson(relPath: string, content: string) {
      files.set(relPath, content);
    },
    async removeAll() {
      files.clear();
    },
  };
}

describe("TranslationCacheStore", () => {
  it("builds sanitized relative paths isolated by sha256, page, language, style, and mode", () => {
    const p1 = buildCacheRelativePath({
      fileSha256: "ABC123DEF",
      pageNumber: 3,
      mode: "layout",
      targetLanguage: "zh-CN",
      style: "academic",
    });
    const p2 = buildCacheRelativePath({
      fileSha256: "abc123def",
      pageNumber: 3,
      mode: "text",
      targetLanguage: "zh-CN",
      style: "academic",
    });
    const p3 = buildCacheRelativePath({
      fileSha256: "../evil/path",
      pageNumber: 1,
      mode: "layout",
      targetLanguage: "en/US",
      style: "readable",
    });

    expect(p1).toBe("abc123def/p3_zh-CN_academic_layout.json");
    expect(p2).toBe("abc123def/p3_zh-CN_academic_text.json");
    expect(p1).not.toBe(p2);
    expect(p3).not.toContain("../");
  });

  it("round-trips entries across memory and disk, isolates variants, and clears cleanly", async () => {
    const storage = createMemoryCacheStorage();
    const identity = { origin: "https://example.org", userId: "user1", token: "test-only" };
    const store = new TranslationCacheStore(storage, () => identity);

    const layoutEntry: CachedPageTranslation = {
      schemaVersion: 1,
      fileSha256: "a".repeat(64),
      pageNumber: 2,
      mode: "layout",
      targetLanguage: "zh-CN",
      style: "academic",
      hasLayout: true,
      imageDataUrl: "data:image/webp;base64,UklGRh4AAABXRUJQVlA4",
      html: "<p>第二页译文</p>",
      cachedAt: "2026-12-20T00:00:00Z",
    };

    const textEntry: CachedPageTranslation = {
      ...layoutEntry,
      mode: "text",
      hasLayout: false,
      imageDataUrl: null,
      html: "<p>清爽文本译文</p>",
    };

    await store.set(layoutEntry);
    await store.set(textEntry);

    // Warm memory hit should not hit disk storage
    const warm = await store.get({
      fileSha256: "A".repeat(64),
      pageNumber: 2,
      mode: "layout",
      targetLanguage: "zh-CN",
      style: "academic",
    });
    expect(warm?.imageDataUrl).toBe(layoutEntry.imageDataUrl);
    expect(storage.readSpy).not.toHaveBeenCalled();

    // Fresh store instance should recover from disk and keep modes isolated
    const coldStore = new TranslationCacheStore(storage, () => identity);
    const coldLayout = await coldStore.get({
      fileSha256: "a".repeat(64),
      pageNumber: 2,
      mode: "layout",
      targetLanguage: "zh-CN",
      style: "academic",
    });
    const coldText = await coldStore.get({
      fileSha256: "a".repeat(64),
      pageNumber: 2,
      mode: "text",
      targetLanguage: "zh-CN",
      style: "academic",
    });
    const wrongStyle = await coldStore.get({
      fileSha256: "a".repeat(64),
      pageNumber: 2,
      mode: "layout",
      targetLanguage: "zh-CN",
      style: "literal",
    });

    expect(coldLayout?.hasLayout).toBe(true);
    expect(coldText?.hasLayout).toBe(false);
    expect(coldText?.html).toBe("<p>清爽文本译文</p>");
    expect(wrongStyle).toBeNull();
    expect(storage.readSpy).toHaveBeenCalledTimes(3);

    const saved = [...storage.files.values()].join("");
    expect(saved).not.toContain("译文");
    expect(saved).not.toContain("data:image");
    expect(saved).not.toContain(identity.token);
    const previous = coldStore.capture();
    identity.userId = "user2";
    expect(await coldStore.get(layoutEntry)).toBeNull();
    await coldStore.set(layoutEntry, previous);
    expect(await coldStore.get(layoutEntry)).toBeNull();
    identity.userId = "user1";
    identity.origin = "https://other.example.org";
    expect(await coldStore.get(layoutEntry)).toBeNull();
    identity.origin = "https://example.org";
    identity.token = "replacement";
    expect(await coldStore.get(layoutEntry)).toBeNull();
    const guestStore = new TranslationCacheStore(storage, () => null);
    const before = [...storage.files];
    expect(await guestStore.get(layoutEntry)).toBeNull();
    await guestStore.set(layoutEntry);
    expect(await guestStore.get(layoutEntry)).toEqual(layoutEntry);
    expect([...storage.files]).toEqual(before);
    expect(await new TranslationCacheStore(storage, () => null).get(layoutEntry)).toBeNull();

    // clearAll wipes both memory and disk storage
    await coldStore.clearAll();
    expect(storage.files.size).toBe(0);
    expect(
      await coldStore.get({
        fileSha256: "a".repeat(64),
        pageNumber: 2,
        mode: "layout",
        targetLanguage: "zh-CN",
        style: "academic",
      }),
    ).toBeNull();
  });
});
