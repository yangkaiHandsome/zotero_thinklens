import { afterEach, describe, expect, it, vi } from "vitest";
import { authApi } from "../src/api/authApi";
import {
  formatBytesCompact,
  formatElapsedSeconds,
  formatProgressCopy,
  probeServerConnectivity,
} from "../src/ui/translationProgress";
import { AuthError, CancelledError, NetworkError } from "../src/utils/errors";

describe("translationProgress helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("formats bytes and elapsed durations cleanly", () => {
    expect(formatBytesCompact(0)).toBe("0 B");
    expect(formatBytesCompact(512)).toBe("512 B");
    expect(formatBytesCompact(284 * 1024)).toBe("284 KB");
    expect(formatBytesCompact(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatElapsedSeconds(8)).toBe("8s");
    expect(formatElapsedSeconds(65)).toBe("1m05s");
  });

  it("returns determinate percentage only during computable upload and honest copy while waiting", () => {
    const uploading = formatProgressCopy({
      event: {
        stage: "uploading",
        mode: "layout",
        pageNumber: 2,
        pageBytes: 200 * 1024,
        uploadedBytes: 100 * 1024,
        totalBytes: 200 * 1024,
        lengthComputable: true,
      },
      waitingServerSec: 0,
      elapsedSec: 2,
      probe: { kind: "idle" },
    });
    expect(uploading.progressPercent).toBe(50);
    expect(uploading.title).toContain("50%");
    expect(uploading.detail).toContain("100 KB / 200 KB");

    const waitingEarly = formatProgressCopy({
      event: { stage: "waiting-server", mode: "layout", pageNumber: 2, pageBytes: 200 * 1024 },
      waitingServerSec: 4,
      elapsedSec: 6,
      probe: { kind: "online", latencyMs: 120 },
    });
    expect(waitingEarly.progressPercent).toBeNull();
    expect(waitingEarly.detail).toContain("200 KB");
    expect(waitingEarly.compact).toContain("服务在线");

    const waitingLong = formatProgressCopy({
      event: { stage: "waiting-server", mode: "layout", pageNumber: 2, pageBytes: 200 * 1024 },
      waitingServerSec: 35,
      elapsedSec: 37,
      probe: { kind: "offline" },
    });
    expect(waitingLong.progressPercent).toBeNull();
    expect(waitingLong.detail).toContain("120s");
    expect(waitingLong.compact).toContain("网络已断开");
  });

  it("classifies server connectivity probe outcomes accurately", async () => {
    const offlineWin = { navigator: { onLine: false } } as unknown as Window;
    expect(await probeServerConnectivity(undefined, offlineWin)).toEqual({ kind: "offline" });

    const onlineWin = { navigator: { onLine: true } } as unknown as Window;
    vi.spyOn(authApi, "getMe").mockResolvedValueOnce({} as any);
    const ok = await probeServerConnectivity(undefined, onlineWin);
    expect(ok.kind).toBe("online");

    vi.spyOn(authApi, "getMe").mockRejectedValueOnce(new AuthError());
    expect(await probeServerConnectivity(undefined, onlineWin)).toEqual({ kind: "auth-invalid" });

    vi.spyOn(authApi, "getMe").mockRejectedValueOnce(new NetworkError());
    expect(await probeServerConnectivity(undefined, onlineWin)).toEqual({ kind: "unreachable" });

    vi.spyOn(authApi, "getMe").mockRejectedValueOnce(new CancelledError());
    expect(await probeServerConnectivity(undefined, onlineWin)).toEqual({ kind: "idle" });
  });
});
