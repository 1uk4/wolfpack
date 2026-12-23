import net from "node:net";
import { describe, expect, it } from "vitest";
import { localPackPorts, portFree, readEnvKey } from "./local-pack.js";

describe("local pack helpers", () => {
  it("reads KEY from .env text: export, quotes, CRLF, empty = missing", () => {
    const k = "ANTHROPIC_API_KEY";
    expect(readEnvKey("A=1\nANTHROPIC_API_KEY=sk-1\n", k)).toBe("sk-1");
    expect(readEnvKey("export ANTHROPIC_API_KEY='sk-2'\n", k)).toBe("sk-2");
    expect(readEnvKey('ANTHROPIC_API_KEY="sk-3"\r\nB=2\r\n', k)).toBe("sk-3");
    expect(readEnvKey("ANTHROPIC_API_KEY=sk-4\r\n", k)).toBe("sk-4");
    expect(readEnvKey('ANTHROPIC_API_KEY=""\n', k)).toBeUndefined();
    expect(readEnvKey("export ANTHROPIC_API_KEY=\n", k)).toBeUndefined();
    expect(readEnvKey("OTHER=x\n", k)).toBeUndefined();
  });
  it("honours the up port env overrides and rejects bad ones", () => {
    expect(localPackPorts({})).toEqual({ wolfd: 3141, console: 3300 });
    expect(localPackPorts({ WOLFPACK_UP_WOLFD_PORT: "3941" })).toEqual({ wolfd: 3941, console: 3300 });
    expect(() => localPackPorts({ WOLFPACK_UP_CONSOLE_PORT: "x" })).toThrow('WOLFPACK_UP_CONSOLE_PORT: "x" is not a port (1-65535)');
  });
  it("sees a wildcard listener as busy", async () => {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, r));
    const port = (s.address() as net.AddressInfo).port;
    try {
      expect(await portFree(port)).toBe(false);
    } finally {
      await new Promise((r) => s.close(r));
    }
    expect(await portFree(port)).toBe(true);
  });
});
