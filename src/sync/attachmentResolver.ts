import { MAX_PDF_SIZE_BYTES } from "../config";
import { computeFileSha256AndBytes } from "../utils/crypto";
import { FileTooLargeError, ThinkLensError } from "../utils/errors";
import { logger } from "../utils/logger";
import {
  attachmentFileExists,
  isLinkedFileAttachment,
  isStoredAttachment,
  promptSelect,
  tryDownloadStoredAttachment,
} from "../utils/zoteroCompat";

export interface ResolvedPdfTarget {
  /** Bibliographic parent item if present, otherwise the standalone attachment itself. */
  targetItem: Zotero.Item;
  /** True when the user selected a standalone PDF without a parent bibliographic entry. */
  isStandaloneAttachment: boolean;
  /** The resolved PDF attachment, or null if no local PDF exists on this item. */
  attachment: Zotero.Item | null;
  /** Absolute file path if local file is present on disk. */
  filePath: string | null;
  /** Friendly filename (ending in .pdf). */
  filename: string;
  /** Error reason when a PDF attachment exists in Zotero DB but file is missing on disk. */
  missingReason?: "linked_missing" | "storage_not_downloaded";
}

function isPdfAttachment(att: Zotero.Item): boolean {
  if (!att.isAttachment()) return false;
  const contentType = String(att.attachmentContentType || "").toLowerCase();
  if (contentType === "application/pdf") return true;
  const filename = String(att.attachmentFilename || att.getField("title") || "").toLowerCase();
  return filename.endsWith(".pdf");
}

function normalizePdfFilename(raw: string): string {
  const cleaned = (raw || "paper.pdf").replace(/[/\\:*?"<>|]/g, "_").trim() || "paper.pdf";
  return cleaned.toLowerCase().endsWith(".pdf") ? cleaned : `${cleaned}.pdf`;
}

export async function resolvePdfTargetForItem(
  selectedItem: Zotero.Item,
  options: { interactive?: boolean } = {},
): Promise<ResolvedPdfTarget> {
  const interactive = options.interactive !== false;

  // Case 1: User directly selected an attachment
  if (selectedItem.isAttachment()) {
    const parentItem = selectedItem.parentID ? Zotero.Items.get(selectedItem.parentID) : null;
    const targetItem = parentItem || selectedItem;
    const isStandaloneAttachment = !parentItem;

    if (!isPdfAttachment(selectedItem)) {
      if (parentItem) {
        return resolvePdfTargetForItem(parentItem, options);
      }
      return {
        targetItem,
        isStandaloneAttachment,
        attachment: null,
        filePath: null,
        filename: "paper.pdf",
      };
    }

    return resolveAttachmentFile(selectedItem, targetItem, isStandaloneAttachment);
  }

  // Case 2: Regular bibliographic item -> inspect PDF child attachments
  if (!selectedItem.isRegularItem()) {
    return {
      targetItem: selectedItem,
      isStandaloneAttachment: false,
      attachment: null,
      filePath: null,
      filename: "paper.pdf",
    };
  }

  const attIds = selectedItem.getAttachments() || [];
  const pdfAttachments: Zotero.Item[] = [];
  for (const id of attIds) {
    const att = Zotero.Items.get(id);
    if (att && isPdfAttachment(att)) {
      pdfAttachments.push(att);
    }
  }

  if (pdfAttachments.length === 0) {
    return {
      targetItem: selectedItem,
      isStandaloneAttachment: false,
      attachment: null,
      filePath: null,
      filename: normalizePdfFilename(String(selectedItem.getField("title") || "paper")),
    };
  }

  let chosen = pdfAttachments[0];
  if (pdfAttachments.length > 1 && interactive) {
    const labels = pdfAttachments.map((att, idx) => {
      const name = String(att.attachmentFilename || att.getField("title") || `PDF #${idx + 1}`);
      return `${idx + 1}. ${name}`;
    });
    const picked = promptSelect(
      "选择要送读的 PDF 附件",
      `该文献包含 ${pdfAttachments.length} 个 PDF 附件（如正文与补充材料），请选择要同步到 ThinkLens 的文件：`,
      labels,
    );
    if (picked < 0) {
      throw new ThinkLensError("已取消选择 PDF 附件。", { code: "CANCELLED" });
    }
    chosen = pdfAttachments[picked] ?? pdfAttachments[0];
  } else if (pdfAttachments.length > 1 && !interactive) {
    // Prefer the first existing local file in batch mode
    for (const candidate of pdfAttachments) {
      if (await attachmentFileExists(candidate)) {
        chosen = candidate;
        break;
      }
    }
  }

  return resolveAttachmentFile(chosen, selectedItem, false);
}

async function resolveAttachmentFile(
  attachment: Zotero.Item,
  targetItem: Zotero.Item,
  isStandaloneAttachment: boolean,
): Promise<ResolvedPdfTarget> {
  const filename = normalizePdfFilename(
    String(attachment.attachmentFilename || attachment.getField("title") || "paper.pdf"),
  );

  let exists = await attachmentFileExists(attachment);
  if (!exists && isStoredAttachment(attachment)) {
    logger.info(`Local stored PDF missing for ${attachment.key}; attempting Zotero sync download`);
    exists = await tryDownloadStoredAttachment(attachment);
  }

  if (!exists) {
    return {
      targetItem,
      isStandaloneAttachment,
      attachment,
      filePath: null,
      filename,
      missingReason: isLinkedFileAttachment(attachment)
        ? "linked_missing"
        : "storage_not_downloaded",
    };
  }

  const filePath = await attachment.getFilePathAsync();
  if (!filePath) {
    return {
      targetItem,
      isStandaloneAttachment,
      attachment,
      filePath: null,
      filename,
      missingReason: isLinkedFileAttachment(attachment)
        ? "linked_missing"
        : "storage_not_downloaded",
    };
  }

  return {
    targetItem,
    isStandaloneAttachment,
    attachment,
    filePath,
    filename,
  };
}

export async function readAndValidateLocalPdf(filePath: string): Promise<{
  sha256: string;
  bytes: Uint8Array;
  size: number;
}> {
  const stat = await IOUtils.stat(filePath);
  const size = Number(stat.size || 0);
  if (size <= 0) {
    throw new ThinkLensError("PDF 文件为空或无法读取。", { code: "EMPTY_PDF" });
  }
  if (size > MAX_PDF_SIZE_BYTES) {
    const mb = (size / (1024 * 1024)).toFixed(1);
    throw new FileTooLargeError(`该 PDF 体积为 ${mb} MB，超过 50 MB 限制，建议压缩后重试。`);
  }
  return computeFileSha256AndBytes(filePath);
}
