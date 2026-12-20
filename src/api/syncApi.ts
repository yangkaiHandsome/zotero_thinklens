import type { MappingsResponse, SyncPayload } from "../types";
import { apiClient } from "./client";

export const syncApi = {
  getSyncPayload(
    projectId: string,
    options?: {
      ifKnowledgeVersion?: string;
      ifAnnotationsVersion?: string;
      ifUpdatedAfter?: string;
    },
  ): Promise<SyncPayload> {
    return apiClient.request<SyncPayload>({
      method: "GET",
      path: `/zotero/projects/${encodeURIComponent(projectId)}/sync-payload`,
      query: {
        if_knowledge_version: options?.ifKnowledgeVersion,
        if_annotations_version: options?.ifAnnotationsVersion,
        if_updated_after: options?.ifUpdatedAfter,
      },
      timeoutMs: 60_000,
    });
  },

  listMappings(limit = 500, offset = 0): Promise<MappingsResponse> {
    return apiClient.request<MappingsResponse>({
      method: "GET",
      path: "/zotero/mappings",
      query: { limit, offset },
      timeoutMs: 60_000,
    });
  },

  linkProject(
    projectId: string,
    params: {
      zoteroLibraryKey: string;
      zoteroItemKey: string;
      zoteroAttachmentKey?: string;
      fileSha256?: string;
    },
  ): Promise<{ project_id: string }> {
    return apiClient.request<{ project_id: string }>({
      method: "PATCH",
      path: `/zotero/projects/${encodeURIComponent(projectId)}/link`,
      json: {
        zotero_library_key: params.zoteroLibraryKey,
        zotero_item_key: params.zoteroItemKey,
        zotero_attachment_key: params.zoteroAttachmentKey,
        file_sha256: params.fileSha256,
      },
      timeoutMs: 20_000,
    });
  },

  unlinkBinding(params: {
    zoteroLibraryKey: string;
    zoteroItemKey: string;
    zoteroAttachmentKey?: string;
  }): Promise<void> {
    return apiClient.request<void>({
      method: "DELETE",
      path: "/zotero/bindings",
      query: {
        zotero_library_key: params.zoteroLibraryKey,
        zotero_item_key: params.zoteroItemKey,
        zotero_attachment_key: params.zoteroAttachmentKey,
      },
      timeoutMs: 20_000,
    });
  },
};
