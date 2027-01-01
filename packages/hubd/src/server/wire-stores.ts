/** Stores wiring: update manifests, machine keys, prefs, usage, KB settings, and the pack registry (moved verbatim out of createHubServer). */
import { hubKeyUsesFile } from "./key-uses-file.js";
import { join } from "node:path";
import type { AsyncLocalStorage } from "node:async_hooks";
import { type EventActor } from "@wolfpack/protocol";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL, createManifestFetcher } from "@wolfpack/client/runtime";
import { HubError } from "./errors.js";
import { OWNER } from "../services/auth/auth.js";
import { createReleaseNotes } from "../services/updates/release-notes.js";
import { createMachineKeys, type MachineKeys } from "../services/registry/machine-keys.js";
import { createStt } from "../adapters/stt.js";
import { createPrefsStore } from "../services/settings/prefs.js";
import { createGraphPositionsStore } from "../services/graph/graph-positions.js";
import { createKbSettingsStore } from "../services/kb/kb-settings.js";
import { createLimitsStore } from "../services/usage/limits.js";
import { createUsageStore } from "../services/usage/usage.js";
import { readPack } from "../ports/pack-file.js";
import { createRegistry, handOffWolfWork } from "../services/registry/registry.js";
import { loadOrCreateSigningKey } from "../adapters/signing-key.js";
import type { createWorkWriter } from "../services/work/work-writes.js";
import type { createEventBus } from "../services/events/events.js";
import type { HubOptions } from "../server.js";

export async function wireStores(opts: HubOptions) {
  const manifestUrl = process.env.WOLFPACK_UPDATE_MANIFEST_URL || DEFAULT_MANIFEST_URL;
  const updateManifests = {
    stable: createManifestFetcher({ url: manifestUrl, fetch: opts.updatesFetch }),
    main: createManifestFetcher({ url: process.env.WOLFPACK_UPDATE_MAIN_MANIFEST_URL || DEFAULT_MAIN_MANIFEST_URL, fetch: opts.updatesFetch }),
  };
  const releaseNotes = createReleaseNotes({ fetch: opts.updatesFetch });
  const machineKeys: MachineKeys = createMachineKeys(opts.dataDir);
  const stt = createStt({ ...opts.stt, usesFile: opts.stt?.usesFile ?? hubKeyUsesFile(opts.dataDir) });
  const prefs = createPrefsStore(opts.dataDir);
  const graphPositions = createGraphPositionsStore(opts.dataDir);
  const usage = createUsageStore({
    usageDir: opts.usageDir ?? join(opts.dataDir, "usage"),
    localLedgerDir: opts.localLedgerDir,
    localMachine: opts.localMachine,
    localPrices: async () => (await readPack(opts.dataDir))?.usage?.prices,
  });
  const limits = createLimitsStore(join(opts.dataDir, "limits.json"), {
    machines: async () => {
      const pack = await readPack(opts.dataDir);
      return pack && Object.keys(pack.machines);
    },
  });
  const kbSettings = createKbSettingsStore(opts.dataDir, { modelsFile: opts.curator?.modelsFile });
  await kbSettings.load();
  /** knowledge.enabled off: contributions and graduation are refused (design 09 §11). Reads keep working. */
  const requireKnowledge = (what: string) => {
    if (!kbSettings.effective().knowledge.enabled)
      throw new HubError("knowledge_disabled", `knowledge is off on this hub (knowledge.enabled): ${what} refused`);
  };
  return { updateManifests, releaseNotes, machineKeys, stt, prefs, graphPositions, usage, limits, kbSettings, requireKnowledge };
}

/** The pack registry, with its write hook, signing key and wolf hand-off. */
export function createHubRegistry(
  opts: HubOptions,
  d: {
    packId: string;
    bus: ReturnType<typeof createEventBus>;
    writerActor: AsyncLocalStorage<{ actor?: EventActor }>;
    writeWork: ReturnType<typeof createWorkWriter>["write"];
    roots: KbRoots;
  },
) {
  const { packId, bus, writerActor, writeWork, roots } = d;
  return createRegistry({
    dataDir: opts.dataDir,
    seed: opts.registrySeed,
    pack: { id: packId, name: packId, owner: OWNER },
    onWrite: (e) => {
      bus.emitV1("pack.revision", e, writerActor.getStore()?.actor ?? { kind: "system", id: "hub" });
      bus.graphChanged(["machine", "wolf", "workspace"]); // inventory changed: new or retired wolf or host, workspace shape
    },
    signing: () => {
      const k = loadOrCreateSigningKey(opts.dataDir);
      return { alg: "ed25519" as const, publicKey: k.publicKeyPem, kid: k.kid };
    },
    handOff: (wolf, to, by) => writeWork(by ? { id: by, kind: "operator" } : { id: "system", kind: "system" }, () => handOffWolfWork(roots, wolf, to, by)),
  });
}
