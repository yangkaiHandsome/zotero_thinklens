import type {
  DuplicateCheckResult,
  EnsureFolderResult,
  PaperMetadata,
  ProjectOut,
} from "../types";
import { apiClient, type MultipartPart } from "./client";

export const projectApi = {
  checkDuplicate(params: {
    file_sha256?: string;
    file_size?: number;
    doi?: string;
    arxiv_id?: string;
    title?: string;
    zotero_library_key?: string;
    zotero_item_key?: string;
    zotero_attachment_key?: string;
  }): Promise<DuplicateCheckResult> {
    return apiClient.request<DuplicateCheckResult>({
      method: "POST",
      path: "/zotero/check-duplicate",
      json: params,
      timeoutMs: 30_000,
    });
  },

  ensureFolder(path: string[], rootFolderId?: string | null): Promise<EnsureFolderResult> {
    return apiClient.request<EnsureFolderResult>({
      method: "POST",
      path: "/zotero/ensure-folder",
      json: {
        path,
        root_folder_id: rootFolderId ?? null,
      },
      timeoutMs: 30_000,
    });
  },

  uploadPdf(params: {
    filename: string;
    bytes: Uint8Array;
    name: string;
    folderId?: string | null;
    allowDuplicate?: boolean;
    paperMetadata?: PaperMetadata | null;
    zoteroLibraryKey?: string;
    zoteroItemKey?: string;
    zoteroAttachmentKey?: string;
  }): Promise<ProjectOut> {
    const parts: MultipartPart[] = [
      {
        name: "file",
        value: {
          filename: params.filename,
          contentType: "application/pdf",
          bytes: params.bytes,
        },
      },
      { name: "name", value: params.name.slice(0, 200) },
      { name: "allow_duplicate", value: params.allowDuplicate ? "true" : "false" },
    ];
    if (params.folderId) {
      parts.push({ name: "folder_id", value: params.folderId });
    }
    if (params.paperMetadata && Object.keys(params.paperMetadata).length > 0) {
      parts.push({
        name: "paper_metadata_json",
        value: JSON.stringify(params.paperMetadata),
      });
    }
    if (params.zoteroLibraryKey) {
      parts.push({ name: "zotero_library_key", value: params.zoteroLibraryKey });
    }
    if (params.zoteroItemKey) {
      parts.push({ name: "zotero_item_key", value: params.zoteroItemKey });
    }
    if (params.zoteroAttachmentKey) {
      parts.push({ name: "zotero_attachment_key", value: params.zoteroAttachmentKey });
    }

    return apiClient.request<ProjectOut>({
      method: "POST",
      path: "/zotero/projects",
      multipart: parts,
      timeoutMs: 240_000,
    });
  },
};
