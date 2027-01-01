import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type JsonWebKey } from "node:crypto";

export const MAX_PLAINTEXT = 3993;
const RECORD_SIZE = 4096;
const SEND_TIMEOUT_MS = 10_000;
const TTL_S = 24 * 60 * 60;
const JWT_LIFE_S = 12 * 60 * 60;
const CONTACT = "https://github.com/1uk4/wolfpack";
const EXACT_HOSTS = new Set(["fcm.googleapis.com"]);
const HOST_SUFFIXES = [".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];

export interface VapidKeys {
  publicKey: string;
  privateJwk: JsonWebKey;
  topicSecret: string;
}
export interface SubscriptionKeys {
  p256dh: string;
  auth: string;
}
/** Resolves with the push service's HTTP status; never follows a redirect. */
export type PushTransport = (url: string, init: { headers: Record<string, string>; body: Buffer; signal: AbortSignal }) => Promise<number>;

const b64 = (b: Buffer) => b.toString("base64url");

export const fetchTransport: PushTransport = async (url, init) => {
  const res = await fetch(url, { method: "POST", headers: init.headers, body: new Uint8Array(init.body), signal: init.signal, redirect: "manual" });
  await res.body?.cancel().catch(() => {});
  return res.status;
};

export function isAllowedEndpoint(endpoint: string): boolean {
  if (endpoint.length > 2048) return false;
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return false;
  return EXACT_HOSTS.has(u.hostname) || HOST_SUFFIXES.some((s) => u.hostname.endsWith(s));
}

export function isSubscriptionKeys(k: SubscriptionKeys): boolean {
  const point = Buffer.from(k.p256dh, "base64url");
  if (point.length !== 65 || point[0] !== 4 || Buffer.from(k.auth, "base64url").length !== 16) return false;
  try {
    const probe = createECDH("prime256v1");
    probe.generateKeys();
    probe.computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

/** `fixed` is for the RFC's example. Padding to the largest size hides the message length. */
export function encrypt(plaintext: Buffer, keys: SubscriptionKeys, fixed: { salt?: Buffer; senderPrivateKey?: Buffer; padTo?: number } = {}): Buffer {
  const padTo = fixed.padTo ?? MAX_PLAINTEXT;
  if (plaintext.length > padTo || padTo > MAX_PLAINTEXT) throw new Error("push payload too large");
  const receiver = Buffer.from(keys.p256dh, "base64url");
  const ecdh = createECDH("prime256v1");
  if (fixed.senderPrivateKey) ecdh.setPrivateKey(fixed.senderPrivateKey);
  else ecdh.generateKeys();
  const sender = ecdh.getPublicKey();
  const salt = fixed.salt ?? randomBytes(16);
  const derive = (ikm: Buffer, s: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync("sha256", ikm, s, info, length));
  const ikm = derive(ecdh.computeSecret(receiver), Buffer.from(keys.auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), receiver, sender]), 32);
  const cipher = createCipheriv(
    "aes-128-gcm",
    derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
    derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
  );
  const record = Buffer.alloc(padTo + 1);
  plaintext.copy(record);
  record[plaintext.length] = 2;
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, size, Buffer.from([sender.length]), sender, cipher.update(record), cipher.final(), cipher.getAuthTag()]);
}

export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { publicKey: b64(point), privateJwk: jwk, topicSecret: b64(randomBytes(32)) };
}

export interface PushTarget extends SubscriptionKeys {
  endpoint: string;
}

export function createPushSender(transport: PushTransport, now: () => number) {
  const tokens = new Map<string, { header: string; until: number }>();
  function authorization(origin: string, vapid: VapidKeys): string {
    const id = `${origin}\n${vapid.publicKey}`;
    const at = Math.floor(now() / 1000);
    const cached = tokens.get(id);
    if (cached && at < cached.until) return cached.header;
    const part = (o: unknown) => b64(Buffer.from(JSON.stringify(o)));
    const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: origin, exp: at + JWT_LIFE_S, sub: CONTACT })}`;
    const key = createPrivateKey({ key: vapid.privateJwk, format: "jwk" });
    const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
    const header = `vapid t=${unsigned}.${b64(signature)}, k=${vapid.publicKey}`;
    if (tokens.size >= 100) tokens.clear();
    tokens.set(id, { header, until: at + JWT_LIFE_S - 60 * 60 });
    return header;
  }
  return async (target: PushTarget, message: { topic: string; payload: Buffer }, vapid: VapidKeys, signal: AbortSignal): Promise<number> => {
    const url = new URL(target.endpoint);
    return transport(url.href, {
      headers: {
        Authorization: authorization(url.origin, vapid),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(TTL_S),
        Urgency: "high",
        Topic: b64(createHmac("sha256", vapid.topicSecret).update(message.topic).digest()).slice(0, 32),
      },
      body: encrypt(message.payload, target),
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
    });
  };
}
