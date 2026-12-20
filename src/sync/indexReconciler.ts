import { syncApi } from "../api/syncApi";
import { authService } from "../auth/authService";
import { config, DEFAULT_ATTACHMENT_PLACEHOLDER } from "../config";
import { syncIndexStore } from "../storage/syncIndexStore";
import type { MappingItem } from "../types";
import { computeFileSha256AndBytes } from "../utils/crypto";
import { AuthError } from "../utils/errors";
import { logger } from "../utils/logger";
import { attachmentFileExists, getLibraryKey } from "../utils/zoteroCompat";

export interface ReconcileResult {
  remoteProjects: number;
  matchedByBinding: number;
  matchedByHash: number;
  refreshedItemIds: number[];
}

/**
 * Rebuilds local `thinklens-sync-index.json` bindings from ThinkLens cloud mappings.
 * 1. Matches explicit cross-machine `(zotero_library_key, zotero_item_key, zotero_attachment_key)` bindings.
 * 2. For unbound remote projects with `file_sha256`, checks candidate local PDFs (filtered by DOI/arXiv/title
 *    first to avoid hashing thousands of unrelated PDFs) and verifies exact SHA-256 before claiming!
 */
export async function reconcileCloudMappings(): Promise<ReconcileResult> {
  const connected = await authService.isConnected();
  if (!connected) {
    throw new AuthError("尚未连接 ThinkLens 账号，无法重建云端关联索引。");
  }

  const serverOrigin = config.getServerOrigin();
  const user = config.getCachedUser(serverOrigin) || (await authService.refreshUserStatus());
  if (!user) {
    throw new AuthError("未能获取当前 ThinkLens 账号信息。");
  }

  // Fetch all remote project mappings (paginated)
  const remoteItems: MappingItem[] = [];
  let offset = 0;
  const pageSize = 500;
  while (true) {
    const res = await syncApi.listMappings(pageSize, offset);
    remoteItems.push(...(res.items || []));
    offset += res.items.length;
    if (remoteItems.length >= res.total || res.items.length === 0) break;
  }

  // Map libraryKey -> libraryID across all loaded Zotero libraries
  const libraries = Zotero.Libraries.getAll() || [];
  const libKeyToId = new Map<string, number>();
  for (const lib of libraries) {
    libKeyToId.set(getLibraryKey(lib.libraryID), lib.libraryID);
  }

  let matchedByBinding = 0;
  let matchedByHash = 0;
  const refreshedItemIds = new Set<number>();
  const matchedProjectIds = new Set<string>();
  const nowIso = new Date().toISOString();

  // Phase 1: Exact cloud ZoteroBinding matches
  for (const remote of remoteItems) {
    for (const binding of remote.bindings || []) {
      const libraryID = libKeyToId.get(binding.zotero_library_key);
      if (libraryID === undefined) continue;

      let item: Zotero.Item | false | null = null;
      try {
        item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, binding.zotero_item_key);
      } catch {
        item = null;
      }
      if (!item || (item as Zotero.Item).deleted) continue;

      const existing = syncIndexStore.getExact({
        serverOrigin,
        userId: user.id,
        libraryKey: binding.zotero_library_key,
        itemKey: binding.zotero_item_key,
        attachmentKey: binding.zotero_attachment_key,
      });

      syncIndexStore.upsert({
        ...(existing || {}),
        serverOrigin,
        userId: user.id,
        libraryID,
        libraryKey: binding.zotero_library_key,
        itemKey: binding.zotero_item_key,
        attachmentKey: binding.zotero_attachment_key || DEFAULT_ATTACHMENT_PLACEHOLDER,
        projectId: remote.project_id,
        projectName: remote.name,
        fileSha256: binding.file_sha256 || remote.file_sha256 || existing?.fileSha256,
        knowledgePageCount: remote.knowledge_page_count,
        annotationCount: remote.annotation_count,
        readingStatus: remote.reading_status,
        lastReadPage: remote.last_read_page,
        pageCount: remote.page_count,
        lastSyncedAt: existing?.lastSyncedAt || remote.updated_at || nowIso,
      });

      matchedByBinding++;
      matchedProjectIds.add(remote.project_id);
      refreshedItemIds.add((item as Zotero.Item).id);
    }
  }

  // Phase 2: Recover unlinked cloud projects by DOI/arXiv/title pre-filter + exact local SHA-256 verification
  const remainingByHash = new Map<string, MappingItem>();
  for (const remote of remoteItems) {
    if (!matchedProjectIds.has(remote.project_id) && remote.file_sha256) {
      remainingByHash.set(remote.file_sha256.toLowerCase(), remote);
    }
  }

  if (remainingByHash.size > 0) {
    const userLibID = Zotero.Libraries.userLibraryID;
    const userLibKey = getLibraryKey(userLibID);
    const localItems = (await Zotero.Items.getAll(userLibID, true, false)) || [];

    // Build quick lookup by normalized DOI / title to avoid hashing unrelated PDFs
    const candidateRemotesByTitle = new Set<string>();
    const candidateRemotesByDoi = new Set<string>();
    for (const r of remainingByHash.values()) {
      if (r.doi) candidateRemotesByDoi.add(r.doi.trim().toLowerCase());
      const normName = (r.name || "").toLowerCase().replace(/[\W_]+/g, "");
      if (normName.length >= 8) candidateRemotesByTitle.add(normName);
    }

    for (const item of localItems) {
      if (remainingByHash.size === 0) break;
      if (!item.isRegularItem()) continue;
      if (syncIndexStore.getForItem(serverOrigin, user.id, userLibID, item.key)) continue;

      const doi = String(item.getField("DOI") || "").trim().toLowerCase();
      const normTitle = String(item.getField("title") || "")
        .toLowerCase()
        .replace(/[\W_]+/g, "");
      const maybeCandidate =
        (doi && candidateRemotesByDoi.has(doi)) ||
        (normTitle.length >= 8 && candidateRemotesByTitle.has(normTitle));
      if (!maybeCandidate) continue;

      const attIds = item.getAttachments() || [];
      for (const attId of attIds) {
        const att = Zotero.Items.get(attId);
        if (!att || att.attachmentContentType !== "application/pdf") continue;
        if (!(await attachmentFileExists(att))) continue;
        const filePath = await att.getFilePathAsync();
        if (!filePath) continue;

        try {
          const { sha256 } = await computeFileSha256AndBytes(filePath);
          const remote = remainingByHash.get(sha256.toLowerCase());
          if (!remote) continue;

          syncIndexStore.upsert({
            serverOrigin,
            userId: user.id,
            libraryID: userLibID,
            libraryKey: userLibKey,
            itemKey: item.key,
            attachmentKey: att.key,
            projectId: remote.project_id,
            projectName: remote.name,
            fileSha256: sha256,
            knowledgePageCount: remote.knowledge_page_count,
            annotationCount: remote.annotation_count,
            readingStatus: remote.reading_status,
            lastReadPage: remote.last_read_page,
            pageCount: remote.page_count,
            lastSyncedAt: remote.updated_at || nowIso,
          });

          void syncApi
            .linkProject(remote.project_id, {
              zoteroLibraryKey: userLibKey,
              zoteroItemKey: item.key,
              zoteroAttachmentKey: att.key,
              fileSha256: sha256,
            })
            .catch((err) => logger.warn("Backfill linkProject failed during reconcile", err));

          remainingByHash.delete(sha256.toLowerCase());
          matchedByHash++;
          refreshedItemIds.add(item.id);
          break;
        } catch (err) {
          logger.debug("Skipped hashing candidate PDF during reconcile", err);
        }
      }
    }
  }

  await syncIndexStore.flushNow();
  return {
    remoteProjects: remoteItems.length,
    matchedByBinding,
    matchedByHash,
    refreshedItemIds: Array.from(refreshedItemIds),
  };
}
