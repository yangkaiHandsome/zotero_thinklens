function getSubtleCrypto(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error("WebCrypto SubtleCrypto is unavailable in this runtime");
  }
  return c.subtle;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function randomBase64Url(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(buf);
  return base64UrlEncode(buf);
}

export function generateCodeVerifier(): string {
  // 48 random bytes -> 64 base64url chars (RFC 7636 requires 43..128 chars)
  return randomBase64Url(48);
}

export function generateState(): string {
  return randomBase64Url(24);
}

export async function computeCodeChallengeS256(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await getSubtleCrypto().digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await getSubtleCrypto().digest("SHA-256", copy);
  return bytesToHex(new Uint8Array(digest));
}

export async function computeFileSha256AndBytes(
  filePath: string,
): Promise<{ sha256: string; bytes: Uint8Array; size: number }> {
  const bytes = await IOUtils.read(filePath);
  const sha256 = await sha256Hex(bytes);
  return { sha256, bytes, size: bytes.byteLength };
}
