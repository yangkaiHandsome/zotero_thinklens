import { config, PREF_PREFIX } from "../config";
import { randomBase64Url } from "../utils/crypto";
import { ThinkLensError } from "../utils/errors";
import { authService } from "./authService";

const limit = 3;
const exhausted = "3 页免费试用已用完，请注册或登录 ThinkLens 继续翻译。";
const key = () => PREF_PREFIX + "pageTrial." + encodeURIComponent(config.getServerOrigin());

export function trialRemaining(): number {
  const value = Zotero.Prefs.get(key() + ".remaining", true);
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= limit
    ? value : limit;
}

export function trialHint(): string {
  const left = trialRemaining();
  return left ? `免登录试译还剩 ${left} 页。重译会计次，查看缓存免费。` : exhausted;
}

// This ID only grants trial requests. Never put it in the account credential store.
export async function withPageAccess<T>(
  send: (overrideToken?: string) => Promise<T>,
): Promise<T> {
  if (await authService.isConnected()) return send();
  const prefix = key();
  const remember = (left: number) => {
    if (prefix === key() && Number.isInteger(left) && left >= 0 && left < trialRemaining()) {
      Zotero.Prefs.set(prefix + ".remaining", left, true);
    }
  };
  if (!trialRemaining()) throw new ThinkLensError(exhausted, { code: "TRIAL_EXHAUSTED" });
  let id = Zotero.Prefs.get(prefix + ".id", true);
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(id)) {
    id = randomBase64Url();
    Zotero.Prefs.set(prefix + ".id", id, true);
  }
  try {
    const result = await send(`zt_trial_${id}`);
    const left = (result as { trial_remaining?: number }).trial_remaining;
    if (typeof left === "number") remember(left);
    return result;
  } catch (error) {
    if (error instanceof ThinkLensError && error.code === "TRIAL_EXHAUSTED") remember(0);
    throw error;
  }
}
