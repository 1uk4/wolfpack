import { generateKeyPairSync, sign } from "node:crypto";

const der = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const seq = (...parts: Uint8Array[]) => der(0x30, ...parts);
const hex = (text: string) => Buffer.from(text, "hex");
const utcTime = (ms: number) =>
  der(
    0x17,
    Buffer.from(
      new Date(ms)
        .toISOString()
        .replace(/[-:T]/g, "")
        .replace(/\.\d+Z/, "Z")
        .slice(2),
    ),
  );

const ECDSA_SHA256 = seq(hex("06082a8648ce3d040302"));
const COMMON_NAME = hex("0603550403");
const ALT_NAME = hex("0603551d11");
const BASIC_CONSTRAINTS = hex("0603551d13");

export function selfSigned(name: string): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const subject = seq(der(0x31, seq(COMMON_NAME, der(0x0c, Buffer.from(name)))));
  const isCa = seq(BASIC_CONSTRAINTS, der(0x04, seq(hex("0101ff"))));
  const altName = seq(ALT_NAME, der(0x04, seq(der(0x82, Buffer.from(name)))));
  const now = Date.now();
  const body = seq(
    der(0xa0, hex("020102")),
    hex("020101"),
    ECDSA_SHA256,
    subject,
    seq(utcTime(now - 3_600_000), utcTime(now + 86_400_000)),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, seq(isCa, altName)),
  );
  const certificate = seq(body, ECDSA_SHA256, der(0x03, hex("00"), sign("sha256", body, privateKey)));
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`,
  };
}
