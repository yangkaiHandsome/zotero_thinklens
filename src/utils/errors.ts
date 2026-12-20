import type { DuplicateMatch } from "../types";

export class ThinkLensError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { code: string; status?: number; retryable?: boolean } = { code: "UNKNOWN_ERROR" },
  ) {
    super(message);
    this.name = "ThinkLensError";
    this.code = options.code;
    this.status = options.status;
    this.retryable = Boolean(options.retryable);
  }
}

export class AuthError extends ThinkLensError {
  constructor(message = "ThinkLens 连接已失效或未授权，请重新连接账号。", code = "AUTH_REQUIRED") {
    super(message, { code, status: 401, retryable: false });
    this.name = "AuthError";
  }
}

export class QuotaError extends ThinkLensError {
  constructor(message = "当前账号 AI / 论文额度不足，请前往 ThinkLens 升级会员。", code = "QUOTA_EXCEEDED") {
    super(message, { code, status: 402, retryable: false });
    this.name = "QuotaError";
  }
}

export class ForbiddenError extends ThinkLensError {
  constructor(message: string, code = "FORBIDDEN") {
    super(message, { code, status: 403, retryable: false });
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends ThinkLensError {
  constructor(message = "云端未找到对应的论文项目（可能已在网页端删除）。", code = "NOT_FOUND") {
    super(message, { code, status: 404, retryable: false });
    this.name = "NotFoundError";
  }
}

export class DuplicateProjectError extends ThinkLensError {
  readonly existingProject?: DuplicateMatch;

  constructor(message: string, existingProject?: DuplicateMatch) {
    super(message, { code: "DUPLICATE_PROJECT", status: 409, retryable: false });
    this.name = "DuplicateProjectError";
    this.existingProject = existingProject;
  }
}

export class FileTooLargeError extends ThinkLensError {
  constructor(message = "PDF 文件超过 50 MB 限制，建议压缩后重试。") {
    super(message, { code: "FILE_TOO_LARGE", status: 413, retryable: false });
    this.name = "FileTooLargeError";
  }
}

export class UpgradeRequiredError extends ThinkLensError {
  readonly minVersion?: string;

  constructor(message = "当前 ThinkLens 插件版本过低，请前往 Zotero 附加组件管理器更新。", minVersion?: string) {
    super(message, { code: "UPGRADE_REQUIRED", status: 426, retryable: false });
    this.name = "UpgradeRequiredError";
    this.minVersion = minVersion;
  }
}

export class RateLimitError extends ThinkLensError {
  constructor(message = "请求过于频繁，请稍后重试。") {
    super(message, { code: "RATE_LIMITED", status: 429, retryable: true });
    this.name = "RateLimitError";
  }
}

export class NetworkError extends ThinkLensError {
  constructor(message = "网络连接失败或请求超时，请检查网络或服务端地址后重试。") {
    super(message, { code: "NETWORK_ERROR", retryable: true });
    this.name = "NetworkError";
  }
}

export class CancelledError extends ThinkLensError {
  constructor(message = "操作已取消。") {
    super(message, { code: "CANCELLED", retryable: false });
    this.name = "CancelledError";
  }
}

function extractDetail(body: unknown): { code?: string; message?: string; existingProject?: DuplicateMatch } {
  if (!body || typeof body !== "object") {
    return typeof body === "string" ? { message: body } : {};
  }
  const record = body as Record<string, unknown>;
  const detail = record.detail;
  if (typeof detail === "string") {
    return { message: detail };
  }
  if (detail && typeof detail === "object") {
    const d = detail as Record<string, unknown>;
    return {
      code: typeof d.code === "string" ? d.code : undefined,
      message: typeof d.message === "string" ? d.message : undefined,
      existingProject:
        d.existing_project && typeof d.existing_project === "object"
          ? (d.existing_project as DuplicateMatch)
          : undefined,
    };
  }
  if (typeof record.message === "string") {
    return {
      code: typeof record.code === "string" ? record.code : undefined,
      message: record.message,
    };
  }
  return {};
}

export function classifyHttpError(
  status: number,
  body: unknown,
  minPluginVersion?: string,
): ThinkLensError {
  const { code, message, existingProject } = extractDetail(body);

  if (status === 401) {
    return new AuthError(message || "ThinkLens 连接已失效或已被撤销，请重新授权。", code || "AUTH_REQUIRED");
  }
  if (status === 402 || code === "QUOTA_EXCEEDED") {
    return new QuotaError(message || "当前账号额度已用尽，请前往 ThinkLens 升级会员。", code || "QUOTA_EXCEEDED");
  }
  if (status === 403) {
    if (code === "PROJECT_LIMIT_EXCEEDED" || code === "PLUS_REQUIRED") {
      return new QuotaError(message || "已达到当前套餐上限，请前往 ThinkLens 升级会员。", code);
    }
    return new ForbiddenError(message || "当前账号权限不足，无法执行此操作。", code || "FORBIDDEN");
  }
  if (status === 404) {
    return new NotFoundError(message || "云端未找到对应的论文或文件夹。", code || "NOT_FOUND");
  }
  if (status === 409) {
    return new DuplicateProjectError(
      message || "云端文献库中已存在相同文献。",
      existingProject,
    );
  }
  if (status === 413) {
    return new FileTooLargeError(message || "PDF 文件超过 50 MB 限制，建议压缩后重试。");
  }
  if (status === 426) {
    return new UpgradeRequiredError(
      message || "当前 ThinkLens 插件版本过低，请更新到最新版本。",
      minPluginVersion,
    );
  }
  if (status === 429) {
    return new RateLimitError(message || "请求过于频繁，正在稍后重试。");
  }
  if (status >= 500) {
    return new ThinkLensError(
      message || `ThinkLens 服务暂时异常（HTTP ${status}），请稍后重试。`,
      { code: code || `HTTP_${status}`, status, retryable: true },
    );
  }
  return new ThinkLensError(
    message || `请求失败（HTTP ${status}）。`,
    { code: code || `HTTP_${status}`, status, retryable: false },
  );
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}
