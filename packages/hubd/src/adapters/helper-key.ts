import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { dirname, join } from "node:path";
import { createSecretFilesPort, type SecretFilesPort } from "../ports/secret-files.js";

export interface HelperSigningKey {
  privateKey: KeyObject;
  publicKeyPem: string;
  fingerprint: string;
}

const helperKeyFile = (dataDir: string) => join(dataDir, "auth", "helper-signing-key.json");

export function readHelperKey(dataDir: string, files: SecretFilesPort = createSecretFilesPort()): HelperSigningKey | undefined {
  const file = helperKeyFile(dataDir);
  try {
    if (files.permissions(file) & 0o077) return undefined;
    const { privateKeyPem } = JSON.parse(files.read(file)) as { privateKeyPem: string };
    const privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== "ed25519") return undefined;
    const publicKey = createPublicKey(privateKey);
    const fingerprint = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    return { privateKey, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string, fingerprint };
  } catch {
    return undefined;
  }
}

const madeFile = (dataDir: string) => join(dataDir, "auth", "helper-signing-key.made");

const present = (files: SecretFilesPort, path: string) => {
  try {
    files.stat(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
};

/** What another user writes here, hubd cannot read. */
export function assertDataOwner(dataDir: string, files: SecretFilesPort = createSecretFilesPort()): void {
  if (process.getuid && files.owner(dataDir) !== process.getuid()) throw new Error(`run this as the user who owns ${dataDir}`);
}

export function newHelperKey(dataDir: string, files: SecretFilesPort = createSecretFilesPort()): HelperSigningKey {
  assertDataOwner(dataDir, files);
  for (const path of [helperKeyFile(dataDir), madeFile(dataDir)]) if (present(files, path)) files.unlink(path);
  return loadOrCreateHelperKey(dataDir, files);
}

export function loadOrCreateHelperKey(dataDir: string, files: SecretFilesPort = createSecretFilesPort()): HelperSigningKey {
  const file = helperKeyFile(dataDir);
  assertDataOwner(dataDir, files);
  if (!present(files, file) && present(files, madeFile(dataDir)))
    throw new Error("the hub's signing key is gone; `hubd helper new-key` makes a new one, and every helper then has to be set up again");
  files.ensureDir(dirname(file), 0o700);
  const privateKeyPem = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  files.createExclusive(file, JSON.stringify({ privateKeyPem }) + "\n");
  const key = readHelperKey(dataDir, files);
  if (!key) throw new Error(`${file} is damaged or readable by others; fix it, or run \`hubd helper new-key\` and set every helper up again`);
  files.createExclusive(madeFile(dataDir), "");
  return key;
}
