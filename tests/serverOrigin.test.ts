import { describe, expect, it, vi } from "vitest";
import { config, isAllowedServerUrl } from "../src/config";
import { ThinkLensApiClient } from "../src/api/client";

describe("Server configuration", () => {
  it.each(["https://thinklens.cn", "http://localhost:8000", "http://127.0.0.1", "http://[::1]:8000"])(
    "allows %s", url => expect(isAllowedServerUrl(url)).toBe(true),
  );

  it.each(["http://example.org", "https://user@example.org", "https://example.org/api",
    "https://example.org?token=example", "file:///tmp", "invalid"])(
    "rejects invalid settings without saving %s", url => {
      expect(() => config.setServerOrigin(url)).toThrow(/HTTPS/);
    },
  );

  it("blocks requests before reading credentials for an old remote HTTP setting", async () => {
    const origin = vi.spyOn(config, "getServerOrigin").mockReturnValue("http://example.org");
    try {
      const transport = vi.fn();
      const client = new ThinkLensApiClient(transport);
      await expect(client.request({ method: "GET", path: "/me" })).rejects.toThrow(/HTTPS/);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      origin.mockRestore();
    }
  });
});
