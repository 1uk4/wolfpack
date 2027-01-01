import { createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createPushSender, encrypt, generateVapidKeys, isAllowedEndpoint } from "./webpush.js";

const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

describe("encrypt", () => {
  it("produces the bytes of the RFC 8291 example", () => {
    const out = encrypt(
      Buffer.from(RFC.plaintext),
      { p256dh: RFC.p256dh, auth: RFC.auth },
      { salt: Buffer.from(RFC.salt, "base64url"), senderPrivateKey: Buffer.from(RFC.senderPrivate, "base64url"), padTo: RFC.plaintext.length },
    );
    expect(out.toString("base64url")).toBe(RFC.body);
  });

  it("makes every message the same size and refuses one over 3993 bytes", () => {
    const keys = { p256dh: RFC.p256dh, auth: RFC.auth };
    expect(encrypt(Buffer.from("a"), keys)).toHaveLength(4096);
    expect(encrypt(Buffer.alloc(3993), keys)).toHaveLength(4096);
    expect(() => encrypt(Buffer.alloc(3994), keys)).toThrow("too large");
  });
});

describe("isAllowedEndpoint", () => {
  it("accepts the known push services over HTTPS", () => {
    for (const url of [
      "https://web.push.apple.com/abc",
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-bl2p.notify.windows.com/w/?token=abc",
    ])
      expect(isAllowedEndpoint(url), url).toBe(true);
  });

  it("refuses everything else a client could make the hub call", () => {
    for (const url of [
      "http://web.push.apple.com/abc",
      "https://web.push.apple.com:8443/abc",
      "https://user:pw@web.push.apple.com/abc",
      "https://127.0.0.1/abc",
      "https://[::1]/abc",
      "https://localhost/abc",
      "https://evilpush.apple.com/abc",
      "https://web.push.apple.com.evil.example/abc",
      "https://evil.example/?h=.push.apple.com",
      "https://evil.example\\@fcm.googleapis.com/abc",
      "https://sub.fcm.googleapis.com/abc",
      `https://web.push.apple.com/${"a".repeat(2048)}`,
      "not a url",
    ])
      expect(isAllowedEndpoint(url), url).toBe(false);
  });
});

describe("push sender", () => {
  it("signs each request for the push service with an ES256 token the public key verifies", async () => {
    const vapid = generateVapidKeys();
    let headers: Record<string, string> = {};
    const send = createPushSender(
      async (_url, init) => {
        headers = init.headers;
        return 201;
      },
      () => 1_800_000_000_000,
    );
    const target = { endpoint: "https://web.push.apple.com/x", p256dh: RFC.p256dh, auth: RFC.auth };
    await send(target, { topic: "card:w:t:c", payload: Buffer.from("{}") }, vapid, new AbortController().signal);

    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(headers["Authorization"]!)!;
    expect(k).toBe(vapid.publicKey);
    const [head, claims, signature] = jwt!.split(".");
    const point = Buffer.from(k!, "base64url");
    const key = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") },
      format: "jwk",
    });
    const raw = Buffer.from(signature!, "base64url");
    expect(raw).toHaveLength(64);
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, raw)).toBe(true);
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      aud: "https://web.push.apple.com",
      exp: 1_800_043_200,
      sub: "https://github.com/1uk4/wolfpack",
    });
    expect(headers).toMatchObject({ TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm" });
    expect(headers["Topic"]).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
