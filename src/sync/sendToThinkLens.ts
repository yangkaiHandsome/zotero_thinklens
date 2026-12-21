import { projectApi } from "../api/projectApi";
import { syncApi } from "../api/syncApi";
import { authService } from "../auth/authService";
import { config, DEFAULT_ATTACHMENT_PLACEHOLDER } from "../config";
import { syncIndexStore } from "../storage/syncIndexStore";
import type { DuplicateMatch, OpenViewMode, ProjectOut } from "../types";
import { handleUserFacingError, ProgressToast, showToast } from "../ui/notifier";
import { AuthError, CancelledError, DuplicateProjectError, ThinkLensError } from "../utils/errors";
import { logger } from "../utils/logger";
import {
  getLibraryKey,
  isGroupLibrary,
  openExternalUrl,
  promptConfirm,
  promptConfirmEx,
  promptSelect,
} from "../utils/zoteroCompat";
import { readAndValidateLocalPdf, resolvePdfTargetForItem } from "./attachmentResolver";
import { extractMetadataFromZoteroItem, getItemCollectionPaths } from "./metadataExtractor";

export type SendMode = "reader" | "workspace" | "sync_only";

export interface SingleSendResult {
  status: "synced" | "reused" | "skipped" | "ambiguous" | "failed";
  projectId?: string;
  projectName?: string;
  reason?: string;
  item: Zotero.Item;
}

export interface SendHooks {
  onIndexChanged?: (itemIds: number[]) => void;
  onReconnect?: () => void;
  onOpenSettings?: () => void;
}

function getItemTitle(item: Zotero.Item): string {
  try {
    return String(item.getField("title") || item.attachmentFilename || "未命名文献").trim();
  } catch {
    return "未命名文献";
  }
}

async function ensureConnectedUser(): Promise<{ userId: string; serverOrigin: string }> {
  const connected = await authService.isConnected();
  if (!connected) {
    throw new AuthError("尚未连接 ThinkLens 账号，请先授权绑定后再发送到网页端。");
  }
  const serverOrigin = config.getServerOrigin();
  let user = config.getCachedUser(serverOrigin);
  if (!user) {
    user = await authService.refreshUserStatus();
  }
  if (!user) {
    throw new AuthError("未能获取当前 ThinkLens 账号信息，请重新连接。");
  }
  return { userId: user.id, serverOrigin };
}

function openProjectInBrowser(projectId: string, view: OpenViewMode, userId: string): void {
  const path = view === "workspace" ? `/workspace/${projectId}` : `/reader/${projectId}`;
  openExternalUrl(config.getWebUrl(path, userId));
}

async function resolveFolderIdForItem(item: Zotero.Item, assertRecipient: () => void): Promise<string | null> {
  if (config.getFolderMappingMode() !== "auto") {
    return null;
  }

  let chosenPath: string[] | null = null;
  if (item.isRegularItem()) {
    const paths = getItemCollectionPaths(item);
    if (paths.length === 1) {
      chosenPath = paths[0].path;
    } else if (paths.length > 1) {
      const labels = [
        ...paths.map((p) => p.path.join(" / ")),
        "仅放入 ThinkLens 根目录（不归类）",
      ];
      const idx = promptSelect(
        "选择 ThinkLens 目标文件夹",
        "该文献在 Zotero 中属于多个分类，请选择要映射到的 ThinkLens 文件夹：",
        labels,
      );
      if (idx >= 0 && idx < paths.length) {
        chosenPath = paths[idx].path;
      }
    }
  }

  if (!chosenPath || chosenPath.length === 0) return null;

  if (!promptConfirm("确认发送分类路径", `将发送「${chosenPath.join(" / ")}」并创建对应文件夹。取消则只放入根目录。`)) {
    return null;
  }
  assertRecipient();
  try {
    const res = await projectApi.ensureFolder(chosenPath);
    return res.folder_id;
  } catch (err) {
    logger.warn("ensureFolder failed; falling back to root folder", err);
    return null;
  }
}

async function resolveAmbiguousMatchInteractive(
  candidates: DuplicateMatch[],
  reasonMessage: string,
): Promise<
  { action: "reuse"; project: DuplicateMatch } | { action: "upload_new" } | { action: "cancel" }
> {
  if (candidates.length === 1) {
    const c = candidates[0];
    const choice = promptConfirmEx(
      "发现相似文献",
      `${reasonMessage}\n\n云端已有项目：《${c.name}》\n\n是否直接打开已有项目，或作为新版本上传？`,
      ["打开已有项目", "取消", "作为新版本上传"],
    );
    if (choice === 0) return { action: "reuse", project: c };
    if (choice === 2) return { action: "upload_new" };
    return { action: "cancel" };
  }

  const options = [
    ...candidates.map(
      (c, i) => `${i + 1}. ${c.name}${c.folder_name ? ` [${c.folder_name}]` : ""}`,
    ),
    "作为新项目重新上传",
  ];
  const picked = promptSelect(
    "选择已有 ThinkLens 项目",
    `${reasonMessage}\n请选择要打开的项目，以免丢失原有对话上下文：`,
    options,
  );
  if (picked < 0) return { action: "cancel" };
  if (picked === candidates.length) return { action: "upload_new" };
  return { action: "reuse", project: candidates[picked] };
}

/**
 * Explicit opt-in single-paper upload to ThinkLens Web (for multi-turn AI Q&A / Knowledge Cards).
 * Whole-library/collection bulk upload and server-side OA fetching are intentionally omitted
 * so Zotero remains the user's primary local PDF manager.
 */
export async function sendSingleItemCore(
  selectedItem: Zotero.Item,
  options: {
    mode: SendMode;
    hooks?: SendHooks;
  },
): Promise<SingleSendResult> {
  const { userId, serverOrigin } = await ensureConnectedUser();

  const resolved = await resolvePdfTargetForItem(selectedItem, {
    interactive: true,
  });
  const targetItem = resolved.targetItem;
  const libraryID = targetItem.libraryID;
  const libraryKey = getLibraryKey(libraryID);
  const itemKey = targetItem.key;
  const attachmentKey = resolved.attachment?.key || DEFAULT_ATTACHMENT_PLACEHOLDER;
  const title = getItemTitle(targetItem);

  // Case A: Attachment exists in DB but file is missing on disk
  if (resolved.attachment && !resolved.filePath) {
    const reason =
      resolved.missingReason === "linked_missing"
        ? "链接的本地 PDF 文件已移动或丢失，请先在 Zotero 中重新定位文件。"
        : "PDF 附件尚未下载到本地（如 WebDAV 未同步），请先在 Zotero 中下载该附件后再试。";
    throw new ThinkLensError(reason, { code: "PDF_FILE_MISSING" });
  }

  // Case B: No PDF attachment
  if (!resolved.filePath) {
    throw new ThinkLensError(
      "该文献没有本地 PDF 附件，请先在 Zotero 中下载或添加 PDF 附件后再发送到 ThinkLens 网页端。",
      { code: "NO_PDF_ATTACHMENT" },
    );
  }

  const assertRecipient = () => {
    const current = authService.getSnapshot();
    if (current.serverOrigin !== serverOrigin || current.user?.id !== userId) {
      throw new CancelledError("账号或服务地址已改变，请重新确认发送。");
    }
  };
  const choice = promptConfirmEx(
    isGroupLibrary(libraryID) ? "确认发送群组库文献到个人账号" : "确认发送文献",
    `《${title}》\n目标服务：${serverOrigin}（当前账号）\n\n先发送文件指纹、大小和 Zotero 文库、条目及附件标识查重。需要新建项目时会上传完整 PDF，可能含批注和嵌入信息。\n\n精简发送使用通用文件名。附带书目信息还会发送标题、作者、年份、出处、DOI、arXiv ID、摘要和标签。分类路径另行确认。`,
    ["精简发送", "取消", "附带书目信息"],
  );
  if (choice !== 0 && choice !== 2) throw new CancelledError();
  const metadata = choice === 2 ? extractMetadataFromZoteroItem(targetItem).metadata : undefined;
  if (metadata && (!targetItem.isRegularItem() || metadata.title === resolved.filename)) {
    delete metadata.title;
  }

  // Validate size, hash SHA-256, check duplicates, upload if needed
  const { sha256, bytes, size } = await readAndValidateLocalPdf(resolved.filePath);

  assertRecipient();
  const dupRes = await projectApi.checkDuplicate({
    file_sha256: sha256,
    file_size: size,
    ...(metadata && { doi: metadata.doi, arxiv_id: metadata.arxiv_id, title: metadata.title }),
    zotero_library_key: libraryKey,
    zotero_item_key: itemKey,
    zotero_attachment_key: attachmentKey,
  });

  assertRecipient();
  let allowDuplicate = false;

  if (dupRes.exists && dupRes.exact_match && dupRes.match) {
    const reused = dupRes.match;
    if (dupRes.match.reason_code !== "binding") {
      void syncApi
        .linkProject(reused.id, {
          zoteroLibraryKey: libraryKey,
          zoteroItemKey: itemKey,
          zoteroAttachmentKey: attachmentKey,
          fileSha256: sha256,
        })
        .catch((err) => logger.warn("Background linkProject failed", err));
    }

    syncIndexStore.upsert({
      serverOrigin,
      userId,
      libraryID,
      libraryKey,
      itemKey,
      attachmentKey,
      projectId: reused.id,
      projectName: reused.name,
      fileSha256: sha256,
      readingStatus: reused.reading_status,
      lastReadPage: reused.last_read_page,
      pageCount: reused.source_page_count ?? null,
      lastSyncedAt: new Date().toISOString(),
    });
    options.hooks?.onIndexChanged?.([targetItem.id]);

    if (options.mode !== "sync_only") {
      openProjectInBrowser(reused.id, options.mode, userId);
    }
    return { status: "reused", projectId: reused.id, projectName: reused.name, item: targetItem };
  }

  if (dupRes.exists && !dupRes.exact_match && dupRes.candidates.length > 0) {
    const decision = await resolveAmbiguousMatchInteractive(
      dupRes.candidates,
      dupRes.match?.match_reason || "检测到相似文献",
    );
    if (decision.action === "cancel") {
      throw new CancelledError();
    }
    if (decision.action === "reuse") {
      const reused = decision.project;
      void syncApi
        .linkProject(reused.id, {
          zoteroLibraryKey: libraryKey,
          zoteroItemKey: itemKey,
          zoteroAttachmentKey: attachmentKey,
          fileSha256: sha256,
        })
        .catch((err) => logger.warn("linkProject failed", err));

      syncIndexStore.upsert({
        serverOrigin,
        userId,
        libraryID,
        libraryKey,
        itemKey,
        attachmentKey,
        projectId: reused.id,
        projectName: reused.name,
        fileSha256: sha256,
        readingStatus: reused.reading_status,
        lastReadPage: reused.last_read_page,
        pageCount: reused.source_page_count ?? null,
        lastSyncedAt: new Date().toISOString(),
      });
      options.hooks?.onIndexChanged?.([targetItem.id]);
      if (options.mode !== "sync_only") {
        openProjectInBrowser(reused.id, options.mode, userId);
      }
      return { status: "reused", projectId: reused.id, projectName: reused.name, item: targetItem };
    }
    allowDuplicate = true;
  }

  const folderId = await resolveFolderIdForItem(targetItem, assertRecipient);
  assertRecipient();

  let uploaded: ProjectOut;
  try {
    uploaded = await projectApi.uploadPdf({
      filename: "document.pdf",
      bytes,
      name: metadata?.title || "PDF 文献",
      folderId,
      allowDuplicate,
      paperMetadata: metadata,
      zoteroLibraryKey: libraryKey,
      zoteroItemKey: itemKey,
      zoteroAttachmentKey: attachmentKey,
    });
  } catch (err) {
    if (err instanceof DuplicateProjectError && err.existingProject) {
      const reusedId = err.existingProject.id;
      syncIndexStore.upsert({
        serverOrigin,
        userId,
        libraryID,
        libraryKey,
        itemKey,
        attachmentKey,
        projectId: reusedId,
        projectName: err.existingProject.name,
        fileSha256: sha256,
        lastSyncedAt: new Date().toISOString(),
      });
      options.hooks?.onIndexChanged?.([targetItem.id]);
      if (options.mode !== "sync_only") {
        openProjectInBrowser(reusedId, options.mode, userId);
      }
      return {
        status: "reused",
        projectId: reusedId,
        projectName: err.existingProject.name,
        item: targetItem,
      };
    }
    throw err;
  }

  syncIndexStore.upsert({
    serverOrigin,
    userId,
    libraryID,
    libraryKey,
    itemKey,
    attachmentKey,
    projectId: uploaded.id,
    projectName: uploaded.name,
    fileSha256: sha256,
    readingStatus: uploaded.reading_status,
    lastReadPage: uploaded.last_read_page,
    pageCount: uploaded.source?.page_count ?? null,
    knowledgePageCount: uploaded.stats?.knowledge_page_count ?? 0,
    lastSyncedAt: new Date().toISOString(),
  });
  options.hooks?.onIndexChanged?.([targetItem.id]);

  if (uploaded.is_scanned_pdf) {
    showToast("ThinkLens 提示", "检测到扫描版 PDF，翻译前可能需要短暂等待 OCR 识别。", 5000);
  }

  if (options.mode !== "sync_only") {
    openProjectInBrowser(uploaded.id, options.mode, userId);
  }

  return {
    status: "synced",
    projectId: uploaded.id,
    projectName: uploaded.name,
    item: targetItem,
  };
}

export async function sendSingleItemToThinkLens(
  item: Zotero.Item,
  mode: SendMode,
  hooks?: SendHooks,
): Promise<void> {
  const toast = new ProgressToast("ThinkLens");
  toast.setLine(`正在发送到网页端：《${getItemTitle(item)}》…`, 25);
  try {
    const result = await sendSingleItemCore(item, { mode, hooks });
    if (result.status === "reused") {
      toast.setLine(`已复用云端文献：《${result.projectName}》`, 100);
    } else if (result.status === "synced") {
      toast.setLine(`已发送至网页端：《${result.projectName}》`, 100);
    }
    toast.close(2200);
  } catch (err) {
    toast.close(500);
    handleUserFacingError(err, hooks);
  }
}

export async function sendItemsToThinkLens(
  items: Zotero.Item[],
  mode: SendMode,
  hooks?: SendHooks,
): Promise<void> {
  const validItems = items.filter((it) => it && (it.isRegularItem() || it.isAttachment()));
  if (validItems.length === 0) {
    showToast("ThinkLens", "请先选择包含 PDF 的文献条目。");
    return;
  }

  if (validItems.length > 1) {
    showToast(
      "ThinkLens 提示",
      "为避免批量上传占用云端空间，网页端精读每次仅支持单篇主动发送；日常翻译请直接双击 PDF 在 Zotero 内使用本地对照翻译。",
      6000,
    );
    return;
  }

  await sendSingleItemToThinkLens(validItems[0], mode, hooks);
}
