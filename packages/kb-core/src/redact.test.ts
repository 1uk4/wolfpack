import { describe, expect, it } from "vitest";
import { scrubSecrets } from "./redact.js";

describe("scrubSecrets", () => {
  it("removes userinfo, Bearer tokens, sk- keys, token query values and exact secrets", () => {
    const t = scrubSecrets("GET https://u:p@h/x?token=abc&k=1 Bearer abc.def-1 sk-ant-abcdef12 and mytoken123", ["mytoken123"]);
    expect(t).not.toMatch(/u:p|abc|sk-ant|mytoken123/);
    expect(t).toContain("k=1");
  });
});
