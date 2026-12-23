/** F18-7 (work-wolfpack-nxXHptO): legacy host token switch, 426 version_mismatch with the supported version, minimum-client floor. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { bearer, mintOperatorToken, mintScopedWorkerToken, mintWorkerToken } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function rig(extra: { refuseLegacyTokens?: boolean; minClientVersion?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-cutover-"));
  tmp.push(dir);
  const legacy = mintWorkerToken(dir, "demo-mac");
  const scoped = mintScopedWorkerToken(dir, "demo-mac");
  const operator = mintOperatorToken(dir);
  const hub = await createHubServer({ dataDir: dir, packId: "demo", ...extra });
  servers.push(hub);
  return { hub, legacy, scoped, operator, get: (h: Record<string, string>) => fetch(`${hub.url}/v1/presence`, { headers: h }) };
}

describe("legacy host-scoped worker tokens", () => {
  it("are refused with a re-pair message when the switch is on", async () => {
    const r = await rig({ refuseLegacyTokens: true });
    const res = await r.get(bearer(r.legacy));
    expect(res.status).toBe(401);
    const { error: body } = (await res.json()) as { error: { code: string; message: string; details?: { reason: string } } };
    expect(body.details?.reason).toBe("repair_required");
    expect(body.message).toContain("re-pair");
    expect((await r.get(bearer(r.operator))).status).toBe(200);
  });

  it("are refused on the link upgrade with the re-pair reason when the switch is on", async () => {
    const r = await rig({ refuseLegacyTokens: true });
    const out = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const q = request(
        `${r.hub.url}/v1/link`,
        {
          headers: {
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            ...bearer(r.legacy),
          },
        },
        (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      q.on("error", reject);
      q.end();
    });
    expect(out.status).toBe(401);
    expect(JSON.parse(out.body).details.reason).toBe("repair_required");
  });

  it("keep working when the switch is off (default), warning once per token id", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = await rig();
      for (let i = 0; i < 3; i++) expect((await r.get(bearer(r.legacy))).status).toBe(200);
      expect((await r.get(bearer(r.scoped))).status).toBe(200);
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("scope-less"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("re-pair");
      expect(lines[0]).not.toContain(r.legacy);
    } finally {
      warn.mockRestore();
    }
  });

  it("leave a machine-scoped worker token working when the switch is on", async () => {
    const r = await rig({ refuseLegacyTokens: true });
    expect((await r.get(bearer(r.scoped))).status).toBe(200);
  });
});

describe("version gate", () => {
  it("answers an old protocol version with 426 version_mismatch and details.supported", async () => {
    const r = await rig();
    const res = await r.get({ ...bearer(r.operator), "X-Protocol-Version": "0" });
    expect(res.status).toBe(426);
    expect(((await res.json()) as { error: unknown }).error).toMatchObject({ code: "version_mismatch", details: { supported: 1 } });
  });

  it("refuses a client below the minimum-client setting and accepts one at it; no floor accepts any client header", async () => {
    const r = await rig({ minClientVersion: "1.2.0" });
    expect((await r.get({ ...bearer(r.operator), "X-Wolfpack-Client": "wolfpack-cli/1.1.9" })).status).toBe(426);
    expect((await r.get({ ...bearer(r.operator), "X-Wolfpack-Client": "wolfpack-cli/1.2.0" })).status).toBe(200);
    const open = await rig();
    expect((await open.get({ ...bearer(open.operator), "X-Wolfpack-Client": "anything goes" })).status).toBe(200);
  });
});
