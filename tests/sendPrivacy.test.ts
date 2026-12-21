import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectApi } from "../src/api/projectApi";
import { authService } from "../src/auth/authService";
import { config } from "../src/config";
import { syncIndexStore } from "../src/storage/syncIndexStore";
import * as resolver from "../src/sync/attachmentResolver";
import * as fields from "../src/sync/metadataExtractor";
import { sendSingleItemCore } from "../src/sync/sendToThinkLens";
import type { ProjectOut, UserInfo } from "../src/types";
import { CancelledError } from "../src/utils/errors";
import * as ui from "../src/utils/zoteroCompat";

const item = {
  key: "abc", libraryID: 1, isRegularItem: () => true, getField: () => "private title",
} as unknown as Zotero.Item;
const send = () => sendSingleItemCore(item, { mode: "sync_only" });

describe("single PDF consent", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    const user = { id: "owner" } as UserInfo;
    vi.spyOn(config, "getCachedUser").mockReturnValue(user);
    vi.spyOn(authService, "isConnected").mockResolvedValue(true);
    vi.spyOn(authService, "getSnapshot").mockReturnValue({
      connected: true, user, serverOrigin: config.getServerOrigin(), pairing: { active: false },
    });
    vi.spyOn(resolver, "resolvePdfTargetForItem").mockResolvedValue({
      targetItem: item, attachment: item, filename: "private.pdf", filePath: "/private.pdf",
      isStandaloneAttachment: false,
    });
    vi.spyOn(resolver, "readAndValidateLocalPdf").mockResolvedValue({
      size: 1, sha256: "hash", bytes: new Uint8Array([1]),
    });
    vi.spyOn(ui, "promptConfirmEx").mockReturnValue(0);
    vi.spyOn(ui, "promptConfirm").mockReturnValue(false);
    vi.spyOn(fields, "getItemCollectionPaths").mockReturnValue([{ id: 1, path: ["sensitive"] }]);
    vi.spyOn(fields, "extractMetadataFromZoteroItem").mockReturnValue({
      metadata: { title: "private title", keywords: ["private"], abstract: "private abstract" }, oaUrl: null,
    });
    vi.spyOn(projectApi, "ensureFolder").mockRejectedValue(new Error("unexpected folder"));
    vi.spyOn(projectApi, "checkDuplicate").mockResolvedValue({
      exists: false, match: null, exact_match: false, candidates: [],
    });
    vi.spyOn(projectApi, "uploadPdf").mockResolvedValue({ id: "project" } as ProjectOut);
    vi.spyOn(syncIndexStore, "upsert").mockImplementation(() => undefined);
  });

  it("cancels before reading or sending document data", async () => {
    vi.mocked(ui.promptConfirmEx).mockReturnValue(1);
    await expect(send()).rejects.toBeInstanceOf(CancelledError);
    expect(resolver.readAndValidateLocalPdf).not.toHaveBeenCalled();
    expect(projectApi.checkDuplicate).not.toHaveBeenCalled();
    expect(projectApi.uploadPdf).not.toHaveBeenCalled();
  });

  it("omits optional data from lookup and upload", async () => {
    await send();
    expect(fields.extractMetadataFromZoteroItem).not.toHaveBeenCalled();
    expect(fields.getItemCollectionPaths).not.toHaveBeenCalled();
    expect(projectApi.ensureFolder).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(projectApi.checkDuplicate).mock.calls)).not.toContain("private");
    const payload = vi.mocked(projectApi.uploadPdf).mock.calls[0][0];
    expect(payload.filename).toBe("document.pdf");
    expect(payload.paperMetadata).toBeUndefined();
    expect(payload.name).not.toContain("private");
  });

  it("asks separately before mapping a folder even with metadata enabled", async () => {
    vi.mocked(ui.promptConfirmEx).mockReturnValue(2);
    vi.spyOn(config, "getFolderMappingMode").mockReturnValue("auto");
    await send();
    expect(ui.promptConfirm).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("sensitive"));
    expect(projectApi.ensureFolder).not.toHaveBeenCalled();
    expect(vi.mocked(projectApi.uploadPdf).mock.calls[0][0].paperMetadata?.keywords).toEqual(["private"]);
  });

  it("stops before upload when account changes during lookup", async () => {
    vi.mocked(projectApi.checkDuplicate).mockImplementation(async () => {
      vi.mocked(authService.getSnapshot).mockReturnValue({
        user: null, serverOrigin: config.getServerOrigin(), connected: false, pairing: { active: false },
      });
      return { exists: false, match: null, exact_match: false, candidates: [] };
    });
    await expect(send()).rejects.toBeInstanceOf(CancelledError);
    expect(projectApi.uploadPdf).not.toHaveBeenCalled();
  });
});
