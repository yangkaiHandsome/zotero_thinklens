import { describe, expect, it } from "vitest";
import { computeCodeChallengeS256, generateCodeVerifier, sha256Hex } from "../src/utils/crypto";
import {
  AuthError,
  classifyHttpError,
  compareSemver,
  DuplicateProjectError,
  FileTooLargeError,
  ForbiddenError,
  NotFoundError,
  QuotaError,
  RateLimitError,
  UpgradeRequiredError,
} from "../src/utils/errors";
import { redactSensitiveText } from "../src/utils/logger";
import { formatColumnStatus } from "../src/ui/itemTreeColumn";

describe("errors, crypto, redaction & column status", () => {
  it("maps all HTTP error statuses to typed ThinkLensError subclasses", () => {
    expect(classifyHttpError(401, { detail: "Invalid token" })).toBeInstanceOf(AuthError);
    expect(classifyHttpError(402, { detail: { code: "QUOTA_EXCEEDED", message: "额度不足" } })).toBeInstanceOf(
      QuotaError,
    );
    expect(
      classifyHttpError(403, { detail: { code: "PROJECT_LIMIT_EXCEEDED", message: "项目数上限" } }),
    ).toBeInstanceOf(QuotaError);
    expect(
      classifyHttpError(403, { detail: { code: "GUEST_ZOTERO_RESTRICTED", message: "访客受限" } }),
    ).toBeInstanceOf(ForbiddenError);
    expect(classifyHttpError(404, { detail: "Not found" })).toBeInstanceOf(NotFoundError);

    const dup = classifyHttpError(409, {
      detail: {
        code: "DUPLICATE_PROJECT",
        message: "已存在",
        existing_project: { id: "p-1", name: "Paper", match_reason: "相同", reason_code: "file_sha256" },
      },
    });
    expect(dup).toBeInstanceOf(DuplicateProjectError);
    expect((dup as DuplicateProjectError).existingProject?.id).toBe("p-1");

    expect(classifyHttpError(413, "Too large")).toBeInstanceOf(FileTooLargeError);
    expect(classifyHttpError(426, "Upgrade", "1.2.0")).toBeInstanceOf(UpgradeRequiredError);
    expect(classifyHttpError(429, "Slow down")).toBeInstanceOf(RateLimitError);
  });

  it("compares SemVer strings accurately", () => {
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
    expect(compareSemver("1.0.0", "1.0.1")).toBe(-1);
    expect(compareSemver("1.2.0", "1.10.0")).toBe(-1);
    expect(compareSemver("2.0.0", "1.9.9")).toBe(1);
  });

  it("computes valid RFC 7636 PKCE S256 challenge and SHA-256 hex", async () => {
    const verifier = generateCodeVerifier();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    const challenge = await computeCodeChallengeS256(verifier);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Known SHA-256("abc")
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("redacts PATs, Bearer tokens, Authorization headers, and local OS usernames", () => {
    const raw =
      "Authorization: Bearer tl_pat_abcDEF1234567890_xyz | file=/Users/sampleuser/Zotero/storage/test.pdf | win=C:\\Users\\Alice\\paper.pdf";
    const redacted = redactSensitiveText(raw);
    expect(redacted).not.toContain("tl_pat_abcDEF");
    expect(redacted).not.toContain("sampleuser");
    expect(redacted).not.toContain("Alice");
    expect(redacted).toContain("/Users/<user>/Zotero");
    expect(redacted).toContain("C:\\Users\\<user>\\paper.pdf");
  });

  it("formats item tree column labels cleanly", () => {
    expect(formatColumnStatus(null)).toBe("");
    expect(formatColumnStatus({ knowledgePageCount: 0, annotationCount: 0 })).toBe("✓ 已同步");
    expect(formatColumnStatus({ knowledgePageCount: 3, annotationCount: 0 })).toBe("✓ 3卡");
    expect(formatColumnStatus({ knowledgePageCount: 0, annotationCount: 4 })).toBe("✓ 4注");
    expect(formatColumnStatus({ knowledgePageCount: 3, annotationCount: 4 })).toBe("✓ 3卡·4注");
  });
});
