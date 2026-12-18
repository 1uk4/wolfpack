/**
 * The default work server of a sandbox: an in-process hubd on the sandbox root. It lives here, above wolfd, so wolfd/sandbox.ts
 * needs no hubd import (the layers only point down); the entry points that start a sandbox (harness index, workerd, the wolfd
 * bin) pass it in as `startWorkServer`.
 */
import { existsSync, lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createHubServer, createTokenStore } from "@wolfpack/hubd";
import type { StartWorkServer } from "./wolfd/sandbox.js";

/** Label of the sandbox's own hub token; each start revokes the previous one, so restarts do not pile up tokens. */
const SANDBOX_TOKEN_LABEL = "sandbox work server";

/**
 * The hub reads work item files under `<dataDir>/kb/base`; a snapshot keeps them in `<root>/base`. Link the one to the other
 * (relative, inside the root) unless something is already there.
 */
function linkWorkBase(root: string): void {
  const kbBase = join(root, "kb", "base");
  try {
    lstatSync(kbBase);
    return;
  } catch { /* absent: link it */ }
  if (!existsSync(join(root, "base"))) mkdirSync(join(root, "base", "domains"), { recursive: true });
  mkdirSync(join(root, "kb"), { recursive: true });
  symlinkSync(join("..", "base"), kbBase);
}

/** The default work server: an in-process hubd on the sandbox root, with an owner token of its own for the sandbox's wolves. */
export const startSandboxHub: StartWorkServer = async ({ ledgerDir, writerLock }) => {
  linkWorkBase(ledgerDir);
  const store = createTokenStore(ledgerDir);
  store.revokeWhere((t) => t.label === SANDBOX_TOKEN_LABEL);
  const minted = store.redeem(store.mintPairingCode({ kind: "console" }).code, SANDBOX_TOKEN_LABEL, "console");
  store.setOwner(minted.tokenId, true);
  const hub = await createHubServer({ dataDir: ledgerDir, writerLock });
  return { url: hub.url, token: minted.token, close: () => hub.close() };
};
