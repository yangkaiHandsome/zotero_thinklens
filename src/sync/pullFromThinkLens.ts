import { syncApi } from "../api/syncApi";
import { authService } from "../auth/authService";
import { config } from "../config";
import { syncIndexStore } from "../storage/syncIndexStore";
import type { SyncIndexRecord, SyncPayload } from "../types";
import { handleUserFacingError, ProgressToast, showToast } from "../ui/notifier";
import { sha256Hex } from "../utils/crypto";
import { AuthError, CancelledError, NotFoundError, ThinkLensError } from "../utils/errors";
import { logger } from "../utils/logger";
import {
  getLibraryKey,
  isGroupLibrary,
  isLibraryEditable,
  promptConfirm,
  promptConfirmEx,
} from "../utils/zoteroCompat";
import {
  detectThinkLensNoteAnchor,
  normalizeNoteHtmlForDiff,
  renderAnnotationsNoteHtml,
  renderKnowledgeCardsNoteHtml,
  type SyncNoteKind,
} from "./noteHtmlConverter";
import type { SendHooks } from "./sendToThinkLens";

const STATUS_TAG_PREFIX = "ThinkLens/";
const READING_STATUS_LABELS: Record<string, string> = {
  unread: "未读",
  reading: "在读",
  intensive: "精读",
  completed: "已读",
};

interface NoteWriteOutcome {
  action: "created" | "updated" | "unchanged" | "skipped";
  noteKey?: string;
  noteHash?: string;
  version?: string;
}

function getParentItem(selectedItem: Zotero.Item): Zotero.Item | null {
  if (selectedItem.isRegularItem()) return selectedItem;
  if (selectedItem.isAttachment() || selectedItem.isNote()) {
    if (selectedItem.parentID) {
      return Zotero.Items.get(selectedItem.parentID) || null;
    }
    return null;
  }
  return null;
}

function findMatchingChildNotes(
  parentItem: Zotero.Item,
  projectId: string,
  kind: SyncNoteKind,
): Zotero.Item[] {
  const noteIds = parentItem.getNotes() || [];
  const matches: Zotero.Item[] = [];
  for (const id of noteIds) {
    const note = Zotero.Items.get(id);
    if (!note || !note.isNote()) continue;
    const anchor = detectThinkLensNoteAnchor(note.getNote() || "");
    if (anchor && anchor.kind === kind && anchor.projectId === projectId) {
      matches.push(note);
    }
  }
  return matches;
}

function applyNoteTag(note: Zotero.Item): void {
  const tagName = config.getNoteTag();
  if (!tagName) return;
  try {
    if (!note.hasTag(tagName)) {
      note.addTag(tagName);
    }
  } catch (err) {
    logger.warn("Failed to add tag to synced note", err);
  }
}

async function syncReadingStatusTagOnItem(parentItem: Zotero.Item, readingStatus: string): Promise<void> {
  if (!config.shouldSyncReadingStatusTags()) return;
  const label = READING_STATUS_LABELS[readingStatus];
  if (!label) return;

  const targetTag = `${STATUS_TAG_PREFIX}${label}`;
  let changed = false;

  try {
    for (const existing of parentItem.getTags() || []) {
      const t = String(existing.tag || "");
      if (t.startsWith(STATUS_TAG_PREFIX) && t !== targetTag) {
        const suffix = t.slice(STATUS_TAG_PREFIX.length);
        if (Object.values(READING_STATUS_LABELS).includes(suffix)) {
          parentItem.removeTag(t);
          changed = true;
        }
      }
    }
    if (!parentItem.hasTag(targetTag)) {
      parentItem.addTag(targetTag);
      changed = true;
    }
    if (changed) {
      await parentItem.saveTx();
    }
  } catch (err) {
    logger.warn("Failed to sync reading status tag", err);
  }
}

async function upsertChildNoteSafe(params: {
  parentItem: Zotero.Item;
  projectId: string;
  kind: SyncNoteKind;
  html: string;
  remoteVersion: string;
  previousNoteKey?: string;
  previousNoteHash?: string;
  remoteUnchanged: boolean;
  hasContent: boolean;
  interactive: boolean;
}): Promise<NoteWriteOutcome> {
  const {
    parentItem,
    projectId,
    kind,
    html,
    remoteVersion,
    previousNoteKey,
    previousNoteHash,
    remoteUnchanged,
    hasContent,
    interactive,
  } = params;

  const kindLabel = kind === "knowledge" ? "知识卡片" : "阅读批注";
  let existingNote: Zotero.Item | null = null;
  let wasDeletedLocally = false;

  if (previousNoteKey) {
    try {
      const byKey = await Zotero.Items.getByLibraryAndKeyAsync(
        parentItem.libraryID,
        previousNoteKey,
      );
      if (byKey && byKey.isNote() && byKey.parentID === parentItem.id && !byKey.deleted) {
        existingNote = byKey;
      } else {
        wasDeletedLocally = true;
      }
    } catch {
      wasDeletedLocally = true;
    }
  }

  if (!existingNote) {
    const scanned = findMatchingChildNotes(parentItem, projectId, kind);
    if (scanned.length === 1) {
      existingNote = scanned[0];
      wasDeletedLocally = false;
    } else if (scanned.length > 1) {
      if (!interactive) {
        return { action: "skipped" };
      }
      const ok = promptConfirm(
        "检测到多个同步子笔记",
        `当前文献下存在 ${scanned.length} 条同类 ThinkLens ${kindLabel}子笔记，无法确定覆盖目标。\n\n是否保留现有笔记并新建一条最新同步笔记？`,
      );
      if (!ok) return { action: "skipped" };
      // Create a fresh note below
      existingNote = null;
      wasDeletedLocally = false;
    }
  }

  // If content unchanged and existing note still intact -> no write needed
  if (remoteUnchanged && existingNote) {
    return {
      action: "unchanged",
      noteKey: existingNote.key,
      noteHash: previousNoteHash,
      version: remoteVersion,
    };
  }

  // Don't create brand-new empty notes if there are zero cards/annotations on first pull
  if (!existingNote && !hasContent) {
    return {
      action: "unchanged",
      version: remoteVersion,
    };
  }

  // If user previously deleted the synced note manually -> confirm before recreating
  if (!existingNote && wasDeletedLocally) {
    if (!interactive) {
      return { action: "skipped" };
    }
    const recreate = promptConfirm(
      "重新创建已删除的 ThinkLens 笔记？",
      `此前同步的 ThinkLens ${kindLabel}子笔记已在 Zotero 中被删除。\n\n是否根据云端最新内容重新创建一条子笔记？`,
    );
    if (!recreate) {
      return { action: "skipped" };
    }
  }

  // User-edit protection: check if user manually edited the existing synced note
  if (existingNote && previousNoteHash) {
    const currentHash = await sha256Hex(normalizeNoteHtmlForDiff(existingNote.getNote() || ""));
    if (currentHash !== previousNoteHash) {
      if (!interactive) {
        logger.warn(`Skipping overwrite of user-edited ${kind} note ${existingNote.key} in batch mode`);
        return {
          action: "skipped",
          noteKey: existingNote.key,
          noteHash: previousNoteHash,
        };
      }
      const choice = promptConfirmEx(
        "检测到本地笔记已被手动修改",
        `ThinkLens ${kindLabel}子笔记在本地有手写修改。为了保护您的笔记，请选择处理方式：`,
        ["保留原笔记并新建同步笔记", "跳过", "覆盖更新原笔记"],
      );
      if (choice === 1) {
        return {
          action: "skipped",
          noteKey: existingNote.key,
          noteHash: previousNoteHash,
        };
      }
      if (choice === 0) {
        existingNote = null;
      }
      // choice === 2 falls through to overwrite existingNote
    }
  }

  if (existingNote) {
    existingNote.setNote(html);
    applyNoteTag(existingNote);
    await existingNote.saveTx();
    const persistedHash = await sha256Hex(normalizeNoteHtmlForDiff(existingNote.getNote() || ""));
    return {
      action: "updated",
      noteKey: existingNote.key,
      noteHash: persistedHash,
      version: remoteVersion,
    };
  }

  const newNote = new Zotero.Item("note");
  newNote.libraryID = parentItem.libraryID;
  newNote.parentID = parentItem.id;
  newNote.setNote(html);
  applyNoteTag(newNote);
  await newNote.saveTx();
  const persistedHash = await sha256Hex(normalizeNoteHtmlForDiff(newNote.getNote() || ""));
  return {
    action: "created",
    noteKey: newNote.key,
    noteHash: persistedHash,
    version: remoteVersion,
  };
}

export async function pullNotesForItem(
  selectedItem: Zotero.Item,
  options: {
    interactive?: boolean;
    hooks?: SendHooks;
  } = {},
): Promise<{
  status: "updated" | "unchanged" | "skipped";
  summaryText: string;
}> {
  const interactive = options.interactive !== false;
  const connected = await authService.isConnected();
  if (!connected) {
    throw new AuthError("尚未连接 ThinkLens 账号，请先绑定账号。");
  }

  const serverOrigin = config.getServerOrigin();
  const user = config.getCachedUser(serverOrigin) || (await authService.refreshUserStatus());
  if (!user) {
    throw new AuthError("未能获取当前 ThinkLens 账号信息，请重新连接。");
  }

  const parentItem = getParentItem(selectedItem);
  if (!parentItem) {
    const msg =
      "独立 PDF 附件没有父文献条目，无法直接挂接子笔记。请先在 Zotero 中右键该 PDF 选择「为父条目创建文献」后再拉取笔记。";
    if (interactive) throw new ThinkLensError(msg, { code: "STANDALONE_ATTACHMENT" });
    return { status: "skipped", summaryText: msg };
  }

  // Group Library permission & explicit share confirmation
  if (isGroupLibrary(parentItem.libraryID)) {
    if (!isLibraryEditable(parentItem.libraryID)) {
      const msg = "您对该 Zotero 群组库没有写入权限，无法回写笔记。";
      if (interactive) throw new ThinkLensError(msg, { code: "GROUP_READONLY" });
      return { status: "skipped", summaryText: msg };
    }
    if (interactive) {
      const ok = promptConfirm(
        "群组库写入确认",
        "该文献位于 Zotero 群组库。回写子笔记后，您的 ThinkLens 个人知识卡片与批注将对群组其他成员可见。\n\n确定继续回写吗？",
      );
      if (!ok) throw new CancelledError();
    }
  }

  const record = syncIndexStore.getForItem(serverOrigin, user.id, parentItem.libraryID, parentItem.key);
  if (!record) {
    const msg = "该文献尚未关联到 ThinkLens 项目。请先送读到 ThinkLens，或在设置中执行「重建云端关联索引」。";
    if (interactive) throw new ThinkLensError(msg, { code: "NOT_LINKED" });
    return { status: "skipped", summaryText: msg };
  }

  let payload: SyncPayload;
  try {
    payload = await syncApi.getSyncPayload(record.projectId, {
      ifKnowledgeVersion: record.knowledgeVersion,
      ifAnnotationsVersion: record.annotationsVersion,
    });
  } catch (err) {
    if (err instanceof NotFoundError && interactive) {
      const clear = promptConfirm(
        "云端项目已不存在",
        "ThinkLens 云端未找到该项目（可能已在网页端删除）。是否清除该文献的本地旧关联记录？",
      );
      if (clear) {
        syncIndexStore.removeAllForItem(serverOrigin, user.id, parentItem.libraryID, parentItem.key);
        options.hooks?.onIndexChanged?.([parentItem.id]);
      }
      return { status: "skipped", summaryText: "已清理失效关联" };
    }
    throw err;
  }

  const pullCards = config.shouldPullKnowledgeCards();
  const pullAnns = config.shouldPullAnnotations();
  const nowIso = new Date().toISOString();

  let cardsOutcome: NoteWriteOutcome = {
    action: "unchanged",
    noteKey: record.knowledgeNoteKey,
    noteHash: record.knowledgeNoteHash,
    version: record.knowledgeVersion,
  };
  let annsOutcome: NoteWriteOutcome = {
    action: "unchanged",
    noteKey: record.annotationNoteKey,
    noteHash: record.annotationNoteHash,
    version: record.annotationsVersion,
  };

  if (pullCards) {
    const html = payload.knowledge_unchanged
      ? ""
      : renderKnowledgeCardsNoteHtml(payload, nowIso);
    cardsOutcome = await upsertChildNoteSafe({
      parentItem,
      projectId: record.projectId,
      kind: "knowledge",
      html,
      remoteVersion: payload.knowledge_version,
      previousNoteKey: record.knowledgeNoteKey,
      previousNoteHash: record.knowledgeNoteHash,
      remoteUnchanged: payload.knowledge_unchanged,
      hasContent: payload.project.knowledge_page_count > 0,
      interactive,
    });
  }

  if (pullAnns) {
    const html = payload.annotations_unchanged
      ? ""
      : renderAnnotationsNoteHtml(payload, nowIso);
    annsOutcome = await upsertChildNoteSafe({
      parentItem,
      projectId: record.projectId,
      kind: "annotations",
      html,
      remoteVersion: payload.annotations_version,
      previousNoteKey: record.annotationNoteKey,
      previousNoteHash: record.annotationNoteHash,
      remoteUnchanged: payload.annotations_unchanged,
      hasContent: payload.project.annotation_count > 0,
      interactive,
    });
  }

  await syncReadingStatusTagOnItem(parentItem, payload.project.reading_status);

  // Persist updated versions ONLY after successful writes
  const updatedRecord: SyncIndexRecord = {
    ...record,
    libraryKey: record.libraryKey || getLibraryKey(parentItem.libraryID),
    projectName: payload.project.name,
    knowledgePageCount: payload.project.knowledge_page_count,
    annotationCount: payload.project.annotation_count,
    readingStatus: payload.project.reading_status,
    lastReadPage: payload.project.last_read_page,
    pageCount: payload.project.page_count,
    knowledgeNoteKey: cardsOutcome.noteKey ?? record.knowledgeNoteKey,
    knowledgeNoteHash: cardsOutcome.noteHash ?? record.knowledgeNoteHash,
    knowledgeVersion:
      cardsOutcome.action === "created" ||
      cardsOutcome.action === "updated" ||
      cardsOutcome.action === "unchanged"
        ? (cardsOutcome.version ?? record.knowledgeVersion)
        : record.knowledgeVersion,
    annotationNoteKey: annsOutcome.noteKey ?? record.annotationNoteKey,
    annotationNoteHash: annsOutcome.noteHash ?? record.annotationNoteHash,
    annotationsVersion:
      annsOutcome.action === "created" ||
      annsOutcome.action === "updated" ||
      annsOutcome.action === "unchanged"
        ? (annsOutcome.version ?? record.annotationsVersion)
        : record.annotationsVersion,
    lastPulledAt: nowIso,
  };

  syncIndexStore.upsert(updatedRecord);
  options.hooks?.onIndexChanged?.([parentItem.id]);

  const wroteAny =
    cardsOutcome.action === "created" ||
    cardsOutcome.action === "updated" ||
    annsOutcome.action === "created" ||
    annsOutcome.action === "updated";

  if (!wroteAny && cardsOutcome.action !== "skipped" && annsOutcome.action !== "skipped") {
    return {
      status: "unchanged",
      summaryText: `已是最新（${payload.project.knowledge_page_count} 张卡片 · ${payload.project.annotation_count} 条批注）`,
    };
  }

  return {
    status: wroteAny ? "updated" : "skipped",
    summaryText: `已同步 ${payload.project.knowledge_page_count} 张知识卡片、${payload.project.annotation_count} 条批注`,
  };
}

export async function pullNotesForItems(
  items: Zotero.Item[],
  hooks?: SendHooks,
): Promise<void> {
  const validItems = items.filter(Boolean);
  if (validItems.length === 0) return;

  if (validItems.length === 1) {
    const toast = new ProgressToast("ThinkLens 笔记回流");
    toast.setLine("正在从 ThinkLens 拉取知识卡片与批注…", 35);
    try {
      const res = await pullNotesForItem(validItems[0], { interactive: true, hooks });
      toast.setLine(res.summaryText, 100);
      toast.close(2800);
    } catch (err) {
      toast.close(500);
      handleUserFacingError(err, hooks);
    }
    return;
  }

  const toast = new ProgressToast("ThinkLens 批量拉取笔记");
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < validItems.length; i++) {
    toast.setLine(
      `拉取中 ${i + 1}/${validItems.length} · 更新 ${updated} · 最新 ${unchanged} · 跳过 ${skipped}`,
      Math.round(((i + 1) / validItems.length) * 100),
    );
    try {
      const res = await pullNotesForItem(validItems[i], { interactive: false, hooks });
      if (res.status === "updated") updated++;
      else if (res.status === "unchanged") unchanged++;
      else skipped++;
    } catch (err) {
      if (err instanceof AuthError) {
        toast.close(500);
        handleUserFacingError(err, hooks);
        return;
      }
      failed++;
      logger.warn("Batch pull failed for item", err);
    }
  }

  await syncIndexStore.flushNow();
  toast.close(3500);
  showToast(
    "ThinkLens 批量拉取完成",
    `更新 ${updated} 篇 · 已最新 ${unchanged} 篇 · 跳过 ${skipped} 篇${failed ? ` · 失败 ${failed} 篇` : ""}`,
    4000,
  );
}
