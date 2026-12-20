import { logger } from "./logger";

export function getZoteroVersion(): string {
  try {
    return String(Zotero.version || "unknown");
  } catch {
    return "unknown";
  }
}

export function getPlatformLabel(): string {
  try {
    if (Zotero.isMac) return "macOS";
    if (Zotero.isWin) return "Windows";
    if (Zotero.isLinux) return "Linux";
  } catch {
    // Ignore
  }
  return "Desktop";
}

export function getDefaultDeviceName(): string {
  return `Zotero ${getZoteroVersion()} (${getPlatformLabel()})`;
}

export function getLibraryKey(libraryID: number): string {
  try {
    const path = (Zotero.URI as any)?.getLibraryPath?.(libraryID);
    if (typeof path === "string" && path.trim()) {
      return path.trim();
    }
  } catch (err) {
    logger.warn("getLibraryPath failed, falling back to local library ID", err);
  }
  return `local/${libraryID}`;
}

export function isGroupLibrary(libraryID: number): boolean {
  try {
    const lib = Zotero.Libraries.get(libraryID);
    return Boolean(lib && (lib as any).libraryType === "group");
  } catch {
    return false;
  }
}

export function isLibraryEditable(libraryID: number): boolean {
  try {
    const lib = Zotero.Libraries.get(libraryID);
    if (!lib) return false;
    if (typeof (lib as any).editable === "boolean") {
      return (lib as any).editable;
    }
    return true;
  } catch {
    return true;
  }
}

export function getSelectedCollections(zoteroPane: any): Zotero.Collection[] {
  if (!zoteroPane) return [];
  // Zotero 10+ supports multi-select collections via getSelectedCollections()
  if (typeof zoteroPane.getSelectedCollections === "function") {
    try {
      const cols = zoteroPane.getSelectedCollections();
      if (Array.isArray(cols)) {
        return cols.filter(Boolean);
      }
    } catch {
      // Fallback below
    }
  }
  // Zotero 7/8/9 single-select API
  if (typeof zoteroPane.getSelectedCollection === "function") {
    try {
      const col = zoteroPane.getSelectedCollection();
      return col ? [col] : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function isStoredAttachment(item: Zotero.Item): boolean {
  const mode = item.attachmentLinkMode;
  return (
    mode === Zotero.Attachments.LINK_MODE_IMPORTED_FILE ||
    mode === Zotero.Attachments.LINK_MODE_IMPORTED_URL
  );
}

export function isLinkedFileAttachment(item: Zotero.Item): boolean {
  return item.attachmentLinkMode === Zotero.Attachments.LINK_MODE_LINKED_FILE;
}

export async function attachmentFileExists(item: Zotero.Item): Promise<boolean> {
  if (typeof (item as any).fileExists === "function") {
    return Boolean(await (item as any).fileExists());
  }
  if (typeof (item as any).fileExistsAsync === "function") {
    return Boolean(await (item as any).fileExistsAsync());
  }
  const path = await item.getFilePathAsync();
  if (!path) return false;
  try {
    return await IOUtils.exists(path);
  } catch {
    return false;
  }
}

export async function tryDownloadStoredAttachment(item: Zotero.Item): Promise<boolean> {
  if (!isStoredAttachment(item)) return false;
  try {
    const runner = (Zotero.Sync as any)?.Runner;
    if (runner && typeof runner.downloadFile === "function") {
      await runner.downloadFile(item);
      return await attachmentFileExists(item);
    }
    const localStorage = (Zotero.Sync as any)?.Storage?.Local;
    if (localStorage && typeof localStorage.downloadFile === "function") {
      await localStorage.downloadFile(item);
      return await attachmentFileExists(item);
    }
  } catch (err) {
    logger.warn("Failed to download stored attachment via Zotero sync", err);
  }
  return false;
}

export function openExternalUrl(url: string): void {
  try {
    Zotero.launchURL(url);
  } catch (err) {
    logger.error("Failed to open external URL", err);
  }
}

export function getMainWindow(): Window | null {
  try {
    return Zotero.getMainWindow() as unknown as Window;
  } catch {
    return null;
  }
}

export function promptConfirm(title: string, message: string): boolean {
  try {
    return Services.prompt.confirm(getMainWindow() as any, title, message);
  } catch {
    return false;
  }
}

export function promptConfirmEx(
  title: string,
  message: string,
  buttons: [string, string?, string?],
): number {
  const ps = Services.prompt as any;
  const pos0 = ps.BUTTON_POS_0 ?? 1;
  const pos1 = ps.BUTTON_POS_1 ?? 256;
  const pos2 = ps.BUTTON_POS_2 ?? 65536;
  const isString = ps.BUTTON_TITLE_IS_STRING ?? 127;
  const flags =
    pos0 * isString +
    (buttons[1] ? pos1 * isString : 0) +
    (buttons[2] ? pos2 * isString : 0);
  const check = { value: false };
  return ps.confirmEx(
    getMainWindow(),
    title,
    message,
    flags,
    buttons[0],
    buttons[1] ?? null,
    buttons[2] ?? null,
    null,
    check,
  );
}

export function promptAlert(title: string, message: string): void {
  try {
    Services.prompt.alert(getMainWindow() as any, title, message);
  } catch {
    // Ignore
  }
}

export function promptSelect(title: string, message: string, items: string[]): number {
  try {
    const out = { value: 0 };
    const ok = Services.prompt.select(getMainWindow() as any, title, message, items, out);
    return ok ? out.value : -1;
  } catch {
    return -1;
  }
}
