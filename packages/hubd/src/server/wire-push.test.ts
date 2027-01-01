import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { createTokenStore } from "../services/auth/auth.js";
import { wirePush } from "./wire-push.js";

const dir = mkdtempSync(join(tmpdir(), "hubd-wire-push-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("wirePush", () => {
  it("reads needs-you with message text hidden for a device that is not the owner's", async () => {
    const tokens = createTokenStore(dir);
    tokens.redeem(tokens.mintPairingCode({ kind: "browser" }).code, "guest", "browser");
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const auth = randomBytes(16);
    let items: NeedsYouItem[] = [];
    const bodies: Buffer[] = [];
    const { notifier, store } = await wirePush({
      dataDir: dir,
      tokens,
      transport: async (_url, init) => (bodies.push(init.body), 201),
      needsYou: {
        read: async (caller) => ({
          items: items.map((i) => ({ ...i, headline: caller.hideMessageText ? "hidden" : "the private text" })),
          counts: { total: items.length, card: 0, approval: 0, conflict: 0, loop: items.length },
          stale: [],
          next: null,
        }),
      },
    });
    const id = tokens.list()[0]!.id;
    await store.keys();
    await notifier.subscribe(id, {
      endpoint: "https://web.push.apple.com/guest",
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    });
    items = [{ key: "loop:work-a-1", kind: "loop", raisedAt: new Date().toISOString(), headline: "" }];
    notifier.changed();
    await expect.poll(() => bodies.length, { timeout: 8000 }).toBe(1);
    await notifier.stop();
    const body = bodies[0]!;
    const sender = body.subarray(21, 86);
    const derive = (ikm: Buffer, salt: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync("sha256", ikm, salt, info, n));
    const ikm = derive(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), sender]), 32);
    const salt = body.subarray(0, 16);
    const cipher = createDecipheriv(
      "aes-128-gcm",
      derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
      derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
    );
    cipher.setAuthTag(body.subarray(-16));
    const plain = Buffer.concat([cipher.update(body.subarray(86, -16)), cipher.final()]).toString();
    expect(plain).toContain('"body":"Loop: hidden"');
  }, 12_000);
});
