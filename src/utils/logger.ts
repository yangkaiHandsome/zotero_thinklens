export type LogLevel = "debug" | "info" | "warn" | "error";

interface LogEntry {
  ts: string;
  level: LogLevel;
  message: string;
}

const MAX_LOG_ENTRIES = 500;
const logBuffer: LogEntry[] = [];

export function redactSensitiveText(input: string): string {
  return input
    // Redact ThinkLens PATs & auth/device codes
    .replace(/\btl_(?:pat|zc|zd)_[A-Za-z0-9_-]{6,}\b/g, "tl_***REDACTED***")
    // Redact Bearer tokens
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1***REDACTED***")
    // Redact Authorization headers without swallowing subsequent log fields
    .replace(/(Authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+)?([^\s"',;\r\n|}]+)/gi, "$1***REDACTED***")
    // Redact macOS / Linux / Windows usernames in local paths
    .replace(/(\/Users\/)([^/\s"'\\]+)/g, "$1<user>")
    .replace(/(\/home\/)([^/\s"'\\]+)/g, "$1<user>")
    .replace(/([A-Za-z]:\\Users\\)([^\\\s"']+)/g, "$1<user>");
}

function append(level: LogLevel, message: string, extra?: unknown): void {
  let rendered = message;
  if (extra !== undefined) {
    if (extra instanceof Error) {
      rendered += ` | ${extra.name}: ${extra.message}`;
    } else if (typeof extra === "string") {
      rendered += ` | ${extra}`;
    } else {
      try {
        rendered += ` | ${JSON.stringify(extra)}`;
      } catch {
        rendered += ` | ${String(extra)}`;
      }
    }
  }
  const safeMsg = redactSensitiveText(rendered);
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    message: safeMsg,
  };
  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOG_ENTRIES) {
    logBuffer.splice(0, logBuffer.length - MAX_LOG_ENTRIES);
  }
  try {
    if (typeof Zotero !== "undefined" && typeof Zotero.debug === "function") {
      Zotero.debug(`[ThinkLens][${level.toUpperCase()}] ${safeMsg}`);
    }
  } catch {
    // Ignore outside Zotero runtime
  }
}

export const logger = {
  debug: (msg: string, extra?: unknown) => append("debug", msg, extra),
  info: (msg: string, extra?: unknown) => append("info", msg, extra),
  warn: (msg: string, extra?: unknown) => append("warn", msg, extra),
  error: (msg: string, extra?: unknown) => append("error", msg, extra),
  exportDiagnostics: (meta?: Record<string, string | number | boolean | null | undefined>): string => {
    const headerLines = [
      "=== ThinkLens for Zotero Diagnostic Log (Redacted) ===",
      `ExportedAt: ${new Date().toISOString()}`,
    ];
    if (meta) {
      for (const [k, v] of Object.entries(meta)) {
        headerLines.push(`${k}: ${redactSensitiveText(String(v ?? ""))}`);
      }
    }
    headerLines.push("------------------------------------------------------");
    const bodyLines = logBuffer.map((e) => `${e.ts} [${e.level.toUpperCase()}] ${e.message}`);
    return [...headerLines, ...bodyLines].join("\n");
  },
  clear: () => {
    logBuffer.length = 0;
  },
};
