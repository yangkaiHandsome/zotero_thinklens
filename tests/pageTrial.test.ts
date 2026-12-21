import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "../src/auth/authService";
import { trialRemaining, withPageAccess } from "../src/auth/pageTrial";
import { ThinkLensError } from "../src/utils/errors";

describe("anonymous page trial", () => {
  beforeEach(() => {
    const prefs = new Map<string, unknown>();
    vi.stubGlobal("Zotero", { Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: unknown) => prefs.set(key, value),
    } });
    vi.spyOn(authService, "isConnected").mockResolvedValue(false);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("keeps a stable trial id, stops before a fourth upload and allows account access", async () => {
    const send = vi.fn(async (id?: string) => ({ id, trial_remaining: trialRemaining() - 1 }));
    const first = await withPageAccess(send);
    expect(first.id).toMatch(/^zt_trial_[A-Za-z0-9_-]{43}$/);
    expect((await withPageAccess(send)).id).toBe(first.id);
    expect((await withPageAccess(send)).trial_remaining).toBe(0);
    await expect(withPageAccess(send)).rejects.toMatchObject({ code: "TRIAL_EXHAUSTED" });
    expect(send).toHaveBeenCalledTimes(3);
    vi.mocked(authService.isConnected).mockResolvedValue(true);
    expect((await withPageAccess(send)).id).toBeUndefined();
  });

  it("keeps the lowest server response and does not charge errors", async () => {
    await expect(withPageAccess(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(trialRemaining()).toBe(3);
    for (const left of [1, 2]) await withPageAccess(async () => ({ trial_remaining: left }));
    expect(trialRemaining()).toBe(1);
    await expect(withPageAccess(async () => {
      throw new ThinkLensError("limit", { code: "TRIAL_EXHAUSTED" });
    })).rejects.toThrow("limit");
    expect(trialRemaining()).toBe(0);
  });
});
