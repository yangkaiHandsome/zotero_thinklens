import { config } from "../config";
import {
  AuthError,
  CancelledError,
  QuotaError,
  ThinkLensError,
  UpgradeRequiredError,
} from "../utils/errors";
import { logger } from "../utils/logger";
import { openExternalUrl, promptAlert, promptConfirmEx } from "../utils/zoteroCompat";

export class ProgressToast {
  private win: any = null;
  private itemProgress: any = null;

  constructor(headline: string) {
    try {
      this.win = new (Zotero as any).ProgressWindow({ closeOnClick: true });
      this.win.changeHeadline(headline);
      this.win.show();
    } catch (err) {
      logger.debug("ProgressWindow unavailable", err);
    }
  }

  setLine(text: string, progress?: number): void {
    try {
      if (!this.win) return;
      if (!this.itemProgress) {
        this.itemProgress = new this.win.ItemProgress("", text);
      } else if (typeof this.itemProgress.setText === "function") {
        this.itemProgress.setText(text);
      }
      if (typeof progress === "number" && typeof this.itemProgress.setProgress === "function") {
        this.itemProgress.setProgress(Math.max(0, Math.min(100, Math.round(progress))));
      }
    } catch {
      // Ignore UI errors
    }
  }

  close(delayMs = 2500): void {
    try {
      if (this.win && typeof this.win.startCloseTimer === "function") {
        this.win.startCloseTimer(delayMs);
      }
    } catch {
      // Ignore
    }
  }
}

export function showToast(headline: string, message: string, durationMs = 3500): void {
  const toast = new ProgressToast(headline);
  toast.setLine(message, 100);
  toast.close(durationMs);
}

export function handleUserFacingError(
  err: unknown,
  handlers?: {
    onReconnect?: () => void;
    onOpenSettings?: () => void;
  },
): void {
  if (err instanceof CancelledError) {
    return;
  }

  if (err instanceof AuthError) {
    const choice = promptConfirmEx(
      "ThinkLens 账号未连接或已失效",
      `${err.message}\n\n是否立即前往连接 ThinkLens 账号？`,
      ["一键连接", "取消", "打开设置"],
    );
    if (choice === 0) {
      handlers?.onReconnect?.();
    } else if (choice === 2) {
      handlers?.onOpenSettings?.();
    }
    return;
  }

  if (err instanceof QuotaError) {
    const choice = promptConfirmEx(
      "ThinkLens 额度提醒",
      `${err.message}\n\n是否前往 ThinkLens 网页端查看或升级套餐？`,
      ["前往 ThinkLens", "关闭"],
    );
    if (choice === 0) {
      openExternalUrl(config.getWebUrl("/projects"));
    }
    return;
  }

  if (err instanceof UpgradeRequiredError) {
    promptAlert(
      "需要更新 ThinkLens 插件",
      `${err.message}\n\n请打开「工具 → 插件」检查更新。`,
    );
    return;
  }

  const msg = err instanceof ThinkLensError || err instanceof Error ? err.message : String(err);
  logger.error("Operation failed", err);
  promptAlert("ThinkLens 操作提示", msg);
}
