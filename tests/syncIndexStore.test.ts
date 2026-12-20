import { describe, expect, it } from "vitest";
import { SyncIndexStore, type SyncIndexPersistence } from "../src/storage/syncIndexStore";

function createMemoryPersistence(): SyncIndexPersistence & { snapshot: () => string | null } {
  let stored: string | null = null;
  return {
    async readText() {
      return stored;
    },
    async writeTextAtomic(content: string) {
      stored = content;
    },
    snapshot: () => stored,
  };
}

describe("SyncIndexStore", () => {
  it("isolates records by serverOrigin and userId and supports O(1) item lookup", async () => {
    const persistence = createMemoryPersistence();
    const store = new SyncIndexStore(persistence);
    await store.load();

    store.upsert({
      serverOrigin: "https://thinklens.cn",
      userId: "user-1",
      libraryID: 1,
      libraryKey: "users/100",
      itemKey: "ITEM01",
      attachmentKey: "ATT01",
      projectId: "proj-prod",
      knowledgePageCount: 3,
      annotationCount: 5,
      lastSyncedAt: "2026-12-19T10:00:00Z",
    });

    store.upsert({
      serverOrigin: "http://localhost:8000",
      userId: "user-1",
      libraryID: 1,
      libraryKey: "users/100",
      itemKey: "ITEM01",
      attachmentKey: "ATT01",
      projectId: "proj-local",
      knowledgePageCount: 1,
      lastSyncedAt: "2026-12-19T11:00:00Z",
    });

    expect(store.getForItem("https://thinklens.cn", "user-1", 1, "ITEM01")?.projectId).toBe("proj-prod");
    expect(store.getForItem("http://localhost:8000", "user-1", 1, "ITEM01")?.projectId).toBe("proj-local");
    expect(store.getForItem("https://thinklens.cn", "user-2", 1, "ITEM01")).toBeNull();

    await store.flushNow();
    expect(persistence.snapshot()).toContain("proj-prod");

    // Reload into fresh instance
    const reloaded = new SyncIndexStore(persistence);
    await reloaded.load();
    expect(reloaded.getForItem("https://thinklens.cn", "user-1", 1, "ITEM01")?.knowledgePageCount).toBe(3);
  });

  it("supports multiple PDF attachments on the same bibliographic item", async () => {
    const store = new SyncIndexStore(createMemoryPersistence());
    await store.load();

    store.upsert({
      serverOrigin: "https://thinklens.cn",
      userId: "user-1",
      libraryID: 1,
      libraryKey: "users/100",
      itemKey: "ITEM01",
      attachmentKey: "ATT_MAIN",
      projectId: "proj-main",
      lastSyncedAt: "2026-12-19T10:00:00Z",
    });
    store.upsert({
      serverOrigin: "https://thinklens.cn",
      userId: "user-1",
      libraryID: 1,
      libraryKey: "users/100",
      itemKey: "ITEM01",
      attachmentKey: "ATT_SUPP",
      projectId: "proj-supp",
      lastSyncedAt: "2026-12-19T12:00:00Z",
    });

    expect(store.getAllForItem("https://thinklens.cn", "user-1", 1, "ITEM01")).toHaveLength(2);
    expect(
      store.getExact({
        serverOrigin: "https://thinklens.cn",
        userId: "user-1",
        libraryKey: "users/100",
        itemKey: "ITEM01",
        attachmentKey: "ATT_MAIN",
      })?.projectId,
    ).toBe("proj-main");
    expect(store.getForItem("https://thinklens.cn", "user-1", 1, "ITEM01")?.projectId).toBe("proj-supp");

    const removed = store.removeAllForItem("https://thinklens.cn", "user-1", 1, "ITEM01");
    expect(removed).toBe(2);
    expect(store.getForItem("https://thinklens.cn", "user-1", 1, "ITEM01")).toBeNull();
  });
});
