/**
 * The hub registry: hosts, wolves, domains, subscriptions. An adapter over `<dataDir>/pack/pack.yaml` (see pack-file.ts): the
 * registry-shaped API and routes are unchanged, the pack is the only store.
 *
 * - First start with no pack.yaml and an old `registry/registry.json`: the one-shot importer builds the pack (pack-import.ts);
 *   registry.json is then left untouched on disk (F18 removes it) and never written again.
 * - Seeded ONCE: when neither file exists and explicit seed sources are given (a domains.yaml and/or wolf.yaml v2 files); the seed is
 *   written as the pack. devices.yaml is not read. Without seed sources nothing is created until the first write.
 * - Every write goes through one promise queue, re-reads the pack, merges the registry change into it (pack-only fields are kept),
 *   writes it atomically with a bumped revision, and then regenerates `<kbBase>/domains.yaml` from `pack.workspaces` (generated, never edited).
 * - An invalid pack.yaml at start is logged loudly; hubd keeps serving the registry.json state (or an empty one), the generated yaml is left
 *   as it is, and writes are refused until the pack is fixed.
 * - Wolf `workspace` (a machine-local path) is not in the pack: it lives in `pack/wolf-cwd.json` until local.yaml readers land (F5-4).
 * - Subscriptions mirror each wolf's `domains`; writing either side keeps the other in step.
 * - "Create wolf" writes only the entry. "Retire wolf" marks it retired and releases its claims through `releaseClaims`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir as mkdirAsync, rename as renameAsync, writeFile as writeFileAsync } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { WolfFileSchema } from "@wolfpack/engine";
import { WolfIdSchema } from "@wolfpack/kb/client";
import {
  GENERATED_DOMAINS_HEADER, OWNER_ASSIGNEE, readableWorkspaces, RegistryDomainSchema, RegistryFileSchema, RegistryHostSchema, RegistryInstancesFileSchema, RegistrySubscriptionSchema, RegistryWolfSchema,
  type LinkWolf, type PackFile, type RegistryFile, type RegistryInstance, type ReportedInstance, type WolfRole,
} from "@wolfpack/protocol";
import { isCompleteStage, loadWorkState } from "@wolfpack/kb/client";
import type { KbRoots } from "@wolfpack/kb/shared";
import { HubError } from "./errors.js";
import { applyPatchOps } from "./work-writes.js";
import { domainsYamlFile, hubRoots, packFile, registryFile } from "./layout.js";
import { parsePack, readPack, writePack } from "./pack-file.js";
import { importRegistryToPack } from "./pack-import.js";

export interface RegistrySeed {
  /** A domains.yaml (the `wolfpack workspace` registry). */
  domainsYaml?: string;
  /** wolf.yaml v2 files, one per wolf. */
  wolfYamls?: string[];
}

export type Collection = "hosts" | "wolves" | "domains" | "subscriptions";

export interface RegistryOptions {
  dataDir: string;
  seed?: RegistrySeed;
  /** Hand every open item of `wolf` (its assignments and its claims) to `to`, inside the hub work writer queue. Returns the item ids reassigned and the claims released. Throws to abort a retire. */
  handOff: (wolf: string, to: string, by?: string) => Promise<{ reassigned: string[]; released: string[] }>;
  /** Item ids `wolf` currently holds (sync read of the work state); used to refuse deleting a wolf that still holds claims. */
  heldBy?: (wolf: string) => string[];
  /** Identity of a pack this hub creates (import, seed, first write). Default: id and name "default", owner "owner" (the hub's single owner identity). An existing pack.yaml always wins. */
  pack?: { id: string; name: string; owner: string };
  /** The hub's published token-signing key (public half). Every pack write keeps it: a write that drops it gets it back, one that names another key is 400 (decision 0016). Undefined: no key yet, nothing pinned. */
  signing?: () => { alg: "ed25519"; publicKey: string; kid: string } | undefined;
  /** Called once per pack write that changed the pack (registry writes, pack routes, the signing publish, the startup seed or import), after the write landed. Never throws into the write. `previous` is null for a first revision. */
  onWrite?: (e: { revision: number; previous: number | null }) => void;
  /** Log sink (seed applied, domains.yaml regeneration failures). Default console. */
  log?: (m: string) => void;
  /** @internal TEST-ONLY seam: replaces the atomic domains.yaml write (failure injection). */
  writeDomainsYaml?: (file: string, text: string) => void;
}

/** Mirrors the CLI's `assertValidDomainName` (the CLI's domain-name rule): hubd does not depend on the cli package. */
const RESERVED_DOMAINS = new Set(["_unclassified", "entries", "registry", "domains"]);
export function assertValidDomainName(name: string): void {
  if (!DOMAIN_NAME.test(name)) throw bad(`invalid domain name "${name}" (lower-case letters, digits, hyphens, 2-40 chars, no leading/trailing hyphen)`);
  if (RESERVED_DOMAINS.has(name)) throw bad(`"${name}" is a reserved name and cannot be a domain`);
}

const NEW_DOMAIN_NAME = /^[a-z0-9]{1,32}$/;

/**
 * A new domain is usable at once: `<kb>/domains/<name>/entries/` and a stub INDEX.md. The stub is written with `wx` so it never
 * overwrites an INDEX.md the curator has already rewritten. A registry persist that fails after this leaves an empty folder, which is harmless.
 * An fs failure (permissions, a file in the way) becomes a HubError with the errno code, so the console shows a real reason.
 */
function makeDomainFolder(kbBase: string, name: string): void {
  const root = join(kbBase, "domains", name);
  try {
    mkdirSync(join(root, "entries"), { recursive: true });
    writeFileSync(join(root, "INDEX.md"), `# ${name}\n\nNo entries yet.\n`, { flag: "wx" });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EEXIST" && existsSync(join(root, "INDEX.md"))) return;
    throw new HubError("invalid_request", `could not create the domain's KB folder: ${code ?? "unknown error"}`);
  }
}

const DOMAIN_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const HOST_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/i;

const empty = (): RegistryFile => ({ version: 1, hosts: [], wolves: [], domains: [], subscriptions: [] });
const today = () => new Date().toISOString().slice(0, 10);
const bad = (m: string) => new HubError("invalid_request", m);

function strip<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** Build the one-time seed from explicit files. Throws HubError(invalid_request) on unreadable or invalid input. */
export function buildSeed(seed: RegistrySeed): RegistryFile {
  const reg = empty();
  if (seed.domainsYaml) {
    let doc: { domains?: Record<string, { label?: unknown; description?: unknown; color?: unknown; created?: unknown } | null> };
    try {
      doc = (yamlParse(readFileSync(seed.domainsYaml, "utf8")) ?? {}) as typeof doc;
    } catch (e) {
      throw bad(`seed domains.yaml unreadable: ${(e as Error).message.split("\n")[0]}`);
    }
    for (const [name, v] of Object.entries(doc.domains ?? {})) {
      assertValidDomainName(name);
      const str = (x: unknown) => (x === undefined || x === null || x === "" ? undefined : String(x));
      reg.domains.push(strip({ name, label: str(v?.label), description: str(v?.description), color: str(v?.color), created: str(v?.created) }));
    }
  }
  for (const file of seed.wolfYamls ?? []) {
    let raw: unknown;
    try {
      raw = yamlParse(readFileSync(file, "utf8"));
    } catch (e) {
      throw bad(`seed wolf.yaml unreadable: ${(e as Error).message.split("\n")[0]}`);
    }
    const p = WolfFileSchema.safeParse(raw);
    if (!p.success) throw bad(`seed wolf.yaml invalid: ${p.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
    const w = p.data;
    if (!WolfIdSchema.safeParse(w.name).success) throw bad(`seed wolf name "${w.name}" is not a valid wolf id`);
    if (reg.wolves.some((x) => x.name === w.name)) throw bad(`seed wolf "${w.name}" appears twice`);
    reg.wolves.push(strip({ name: w.name, domains: (Array.isArray(w.workspaces) ? w.workspaces : w.domains) ?? [], tools: w.tools, workspace: w.cwd ?? w.workspace, tiers: w.tiers, status: "active" as const }));
  }
  for (const w of reg.wolves) {
    for (const d of w.domains) {
      if (!reg.domains.some((x) => x.name === d)) throw bad(`seed wolf "${w.name}" subscribes to domain "${d}", which is not in the seeded domains`);
    }
  }
  resync(reg);
  return reg;
}

/** subscriptions = wolves x domains (keeps existing order where possible). */
function resync(reg: RegistryFile): void {
  reg.subscriptions = reg.wolves.flatMap((w) => [...new Set(w.domains)].map((domain) => ({ wolf: w.name, domain })));
}

/**
 * The generated `<kbBase>/domains.yaml` text, from `pack.workspaces`: the `domains:` format the KB readers and the librarian gate parse
 * (label, description, created, color). A comment header says it is generated. See docs/architecture/decisions/0014-generated-domains-yaml.md.
 */
export function renderDomainsYaml(pack: Pick<PackFile, "workspaces">): string {
  const domains: Record<string, Record<string, string>> = {};
  for (const [name, w] of Object.entries(pack.workspaces ?? {})) domains[name] = strip({ label: w.label, description: w.description, created: w.created, color: w.color }) as Record<string, string>;
  return `${GENERATED_DOMAINS_HEADER} \u2014 do not edit\n` + yamlStringify({ domains });
}

/** The registry view of a pack. `cwd` is the wolf-cwd sidecar (workspace paths are not in the pack). */
function packToRegistry(pack: PackFile, cwd: Record<string, string>): RegistryFile {
  const reg = RegistryFileSchema.parse({
    version: 1,
    hosts: Object.entries(pack.machines).map(([name, m]) => strip({ name, address: m.address, notes: m.notes })),
    wolves: Object.entries(pack.wolves).map(([name, w]) => strip({ name, host: w.machine, domains: readableWorkspaces(w.roles), tools: w.tools ?? [], workspace: cwd[name], tiers: w.tiers, status: w.status })),
    domains: Object.entries(pack.workspaces ?? {}).map(([name, w]) => strip({ name, ...w })),
  });
  resync(reg);
  return reg;
}

/** Merge a registry state into the pack: registry fields are overwritten, every pack-only field (roles of kept domains, machine roles and channel, budgets, keys, ...) is kept. */
function applyToPack(cur: PackFile | undefined, d: RegistryFile, id: { id: string; name: string; owner: string }): PackFile {
  const base: PackFile = cur ?? { version: 1, revision: 0, pack: id, devices: [], machines: {}, keys: {}, plugins: {}, channels: {}, wolves: {} };
  const machines: PackFile["machines"] = {};
  for (const h of d.hosts) {
    const prev = base.machines[h.name] ?? { roles: ["worker"], channel: "stable" as const };
    machines[h.name] = strip({ ...prev, address: h.address, notes: h.notes });
  }
  const wolves: PackFile["wolves"] = {};
  for (const w of d.wolves) {
    const prev = base.wolves[w.name];
    // The registry's `domains` list is the wolf's readable workspaces (derived from its roles), so it is the whole role map: a workspace
    // that is listed keeps its role (a librarian stays one), a new one starts as contributor, one that was dropped loses its role.
    const exists = new Set(d.domains.map((x) => x.name));
    const roles: Record<string, WolfRole> = Object.fromEntries(
      [...new Set(w.domains)].filter((x) => exists.has(x)).map((x) => [x, prev?.roles?.[x] ?? "contributor"]),
    );
    wolves[w.name] = strip({
      ...(prev ?? { budget: { mode: "none" as const }, plugins: [] }),
      machine: w.host,
      status: w.status,
      tools: w.tools.length ? w.tools : undefined,
      tiers: w.tiers as PackFile["wolves"][string]["tiers"],
      roles: Object.keys(roles).length ? roles : undefined,
    }) as PackFile["wolves"][string];
  }
  const workspaces = Object.fromEntries(d.domains.map((x) => [x.name, strip({ ...base.workspaces?.[x.name], label: x.label, description: x.description, color: x.color, created: x.created })]));
  return strip({ ...base, machines, wolves, workspaces: d.domains.length ? workspaces : undefined }) as PackFile;
}

function atomicWrite(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export interface Registry {
  /** The one wolf list, derived from the pack (`list("wolves")` returns the same rows). */
  wolvesView(): unknown[];
  list(c: Collection): unknown[];
  get(c: Collection, name: string): unknown;
  create(c: Collection, body: unknown): Promise<unknown>;
  update(c: Collection, name: string, body: Record<string, unknown>): Promise<unknown>;
  remove(c: Collection, name: string): Promise<string>;
  isRetired(name: string): boolean;
  retire(name: string): Promise<{ wolf: unknown; released: string[] }>;
  /**
   * Worker link: a hello from `hostId`. Only wolves the operator pre-registered are accepted, and only when they are unowned or already
   * on this host. Domains are the registry's: reported domains are only compared (domainMismatch), never written. Returns the retired names (never resurrected) and the rejected ones (unknown, or owned by another host).
   */
  applyHello(hostId: string, wolves: LinkWolf[]): Promise<{ retired: string[]; rejected: string[]; domainMismatch: { wolf: string; reported: string[]; granted: string[] }[] }>;
  /** Worker link: replace ONLY `hostId`'s instance rows with `list` (host, id and seenAt are stamped here). Kept in a machine-local sidecar, not in pack.yaml. */
  setInstances(hostId: string, list: ReportedInstance[]): Promise<void>;
  /** Every host's reported workspace instances. */
  instances(): RegistryInstance[];
  /** Worker link: a wolf appeared on `hostId`. */
  addWolf(hostId: string, wolf: LinkWolf): Promise<"ok" | "retired" | "rejected">;
  /** Worker link: a wolf left `hostId`: its host is cleared, the entry is kept. */
  /** KB capability flags last reported by the wolf's worker over the link (in memory only; never persisted, never operator-set). Absent = none claimed. */
  kbFlags(name: string): { librarian: boolean; kbReadable: boolean; color?: string };
  removeWolf(hostId: string, name: string): Promise<void>;
  /** Called after every registry change that reached memory (grants may have moved). Returns an unsubscribe. */
  onChange(l: () => void): () => void;
  /** Resolves when queued writes are done. */
  idle(): Promise<void>;
  /**
   * THE one pack write path (pack routes and registry writes share its queue): under the queue, read pack.yaml, run `check` (the If-Match
   * precondition), run `fn` on a copy, validate and write it with exactly one revision bump, regenerate domains.yaml, notify listeners.
   * `fn` returns the whole next pack and the caller's result. Throws not_found when there is no pack yet.
   */
  mutatePack<T>(fn: (cur: PackFile) => { next: PackFile | undefined; out: T } | Promise<{ next: PackFile | undefined; out: T }>, o?: { check?: (cur: PackFile) => void }): Promise<{ pack: PackFile; out: T; changed: boolean }>;
  /** Retire a wolf (the one implementation; `retire` below and POST /v1/wolves/:name/retire both use it). */
  retireWolf(name: string, o?: { to?: string; by?: string; check?: (cur: PackFile) => void }): Promise<{ pack: PackFile; reassigned: string[]; released: string[]; changed: boolean }>;
  /** The pack as it is on disk now (queued behind pending writes), or undefined when there is none. */
  readPack(): Promise<PackFile | undefined>;
  /** Item ids `wolf` holds a claim on (empty when the hub gave no way to look). */
  heldItems(wolf: string): string[];
  /** The wolf's role map (workspace -> role) from the pack as last read or written; undefined when it has none. The one lookup for role checks. */
  rolesOf(wolf: string): Readonly<Record<string, WolfRole>> | undefined;
}

export function createRegistry(opts: RegistryOptions): Registry {
  /** Keep the hub's published signing block on every pack write: restore it when dropped, 400 when another key is named. */
  const pinSigning = (p: PackFile): PackFile => {
    let pin: ReturnType<NonNullable<RegistryOptions["signing"]>>;
    try {
      pin = opts.signing?.();
    } catch {
      pin = undefined;
    }
    if (!pin) return p;
    if (p.signing && (p.signing.publicKey !== pin.publicKey || p.signing.kid !== pin.kid)) throw new HubError("invalid_request", "signing is the hub key and cannot be changed through the pack");
    return { ...p, signing: pin };
  };
  const wrote = (revision: number, previous: number | null) => {
    try {
      opts.onWrite?.({ revision, previous });
    } catch {
      /* an observer never breaks a registry write */
    }
  };
  const file = registryFile(opts.dataDir);
  const log = opts.log ?? ((m: string) => console.log(m));
  const writeYaml = opts.writeDomainsYaml ?? atomicWrite;
  const yamlFile = domainsYamlFile(opts.dataDir);
  const identity = opts.pack ?? { id: "default", name: "default", owner: "owner" };
  const cwdFile = join(dirname(packFile(opts.dataDir)), "wolf-cwd.json");
  const readCwd = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(cwdFile, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  };
  const cwdOf = (r: RegistryFile) => Object.fromEntries(r.wolves.filter((w) => w.workspace).map((w) => [w.name, w.workspace as string]));
  const writeCwd = (c: Record<string, string>) => atomicWrite(cwdFile, JSON.stringify(c, null, 2) + "\n");
  // Instance rows live in a machine-local sidecar of their own (not in registry.json, not in pack.yaml). `seenAt` is kept in memory
  // and only a real change of the rows is written, so a heartbeat-like repeat report costs no disk write.
  const instancesFile = join(dirname(packFile(opts.dataDir)), "registry-instances.json");
  let instanceRows: RegistryInstance[] = (() => {
    let text: string;
    try {
      text = readFileSync(instancesFile, "utf8");
    } catch {
      return [];
    }
    try {
      return RegistryInstancesFileSchema.parse(JSON.parse(text)).instances;
    } catch (e) {
      log(`hubd: ${instancesFile} is unreadable (${(e as Error).message.split("\n")[0]}); moved to .corrupt, instances start empty`);
      try { renameSync(instancesFile, `${instancesFile}.corrupt`); } catch { /* best effort */ }
      return [];
    }
  })();
  let instanceTail: Promise<void> = Promise.resolve();
  const rowsKey = (l: RegistryInstance[]) => JSON.stringify(l.map(({ seenAt, ...r }) => r).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)));
  const sameRows = (a: RegistryInstance[], b: RegistryInstance[]) => rowsKey(a) === rowsKey(b);
  const persistInstances = async (rows: RegistryInstance[]) => {
    await mkdirAsync(dirname(instancesFile), { recursive: true });
    const tmp = `${instancesFile}.tmp`;
    await writeFileAsync(tmp, JSON.stringify({ instances: rows }, null, 2) + "\n");
    await renameAsync(tmp, instancesFile);
  };
  /** Serialised: every change of the rows (a report, a prune) queues behind the previous one. */
  const changeInstances = (edit: (rows: RegistryInstance[]) => RegistryInstance[]): Promise<void> => {
    const run = instanceTail.then(async () => {
      const prev = instanceRows;
      const next = edit(prev);
      const changed = !sameRows(prev, next);
      instanceRows = next; // seenAt moves in memory even when nothing else did
      if (!changed) return;
      try {
        await persistInstances(next);
      } catch (e) {
        instanceRows = prev; // memory never runs ahead of the disk
        throw e;
      }
    });
    instanceTail = run.catch(() => {});
    return run;
  };
  let reg: RegistryFile;
  let curPack: PackFile | undefined;
  let cwd: Record<string, string> = {};
  let packError: string | undefined;
  let startup: "none" | "import" | "seed" = "none";
  if (existsSync(packFile(opts.dataDir))) {
    try {
      curPack = parsePack(yamlParse(readFileSync(packFile(opts.dataDir), "utf8")));
    } catch (e) {
      packError = (e as Error).message.split("\n")[0] ?? "invalid";
      log(`hubd: ERROR ${packFile(opts.dataDir)} is invalid (${packError}). To repair: fix pack.yaml by hand and restart hubd. Until then registry writes are refused, the generated domains.yaml is left as it is, and if registry.json is gone wolves will be refused (they are unknown to the hub).`);
    }
  }
  if (curPack) {
    cwd = readCwd();
    reg = packToRegistry(curPack, cwd);
  } else if (existsSync(file)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`hubd: registry file ${file} is not valid JSON: ${(e as Error).message}`);
    }
    const p = RegistryFileSchema.safeParse(parsed);
    if (!p.success) throw new Error(`hubd: registry file ${file} is invalid: ${p.error.issues[0]?.path.join(".")}: ${p.error.issues[0]?.message}`);
    reg = p.data;
    cwd = cwdOf(reg);
    if (!packError) startup = "import";
  } else if (opts.seed && (opts.seed.domainsYaml || opts.seed.wolfYamls?.length)) {
    reg = buildSeed(opts.seed);
    cwd = cwdOf(reg);
    if (!packError) startup = "seed";
  } else reg = empty();
  // pack.yaml is the source; domains.yaml is derived. Regenerate it at every start so a lost or hand-edited file is repaired.
  const regenNow = (pack: PackFile) => {
    try {
      writeYaml(yamlFile, renderDomainsYaml(pack));
    } catch (e) {
      log(`hubd: domains.yaml regeneration failed (will retry on the next registry write or at startup): ${(e as Error).message}`);
    }
  };
  if (curPack) regenNow(curPack);
  // A registry domain with no KB folder at all (seeded domains, installs made before this existed) gets one at start, because KB
  // revisions only know domains that have a folder, so the wolf's kb sync would get 404 forever. A folder that already exists is
  // never touched (no entries/, no stub INDEX.md: revisions would commit it). Failures are logged; startup never crashes.
  const startKbBase = hubRoots(opts.dataDir).kbBase;
  for (const d of reg.domains) {
    const shown = JSON.stringify(String(d.name).slice(0, 64));
    if (!DOMAIN_NAME.test(d.name)) {
      log(`hubd: could not create the KB folder for domain ${shown}: not a valid domain name`);
      continue;
    }
    if (existsSync(join(startKbBase, "domains", d.name))) continue;
    try {
      makeDomainFolder(startKbBase, d.name);
    } catch (e) {
      log(`hubd: could not create the KB folder for domain ${shown}: ${(e as Error).message}`);
    }
  }

  const changeListeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...changeListeners]) {
      try {
        l();
      } catch {
        /* a listener never breaks a registry write */
      }
    }
  };
  // The in-memory registry is a CACHE of pack.yaml. Its write path (mutate, mutatePack) replaces it from the file it just wrote, so reads never
  // poll the disk. Another writer of pack.yaml is outside the contract (decision 0015): restart hubd after a hand edit.
  // One queue for every registry write; a failed write does not poison the next. The first queue entry is the startup import / seed.
  let importedPack = false;
  let tail: Promise<unknown> = (async () => {
    if (startup === "none") return;
    try {
      if (startup === "import") {
        const r = await importRegistryToPack(opts.dataDir, { packId: identity.id, name: identity.name, owner: identity.owner });
        if (r.status === "imported") {
          log(`hubd: imported registry.json into pack.yaml (pack "${identity.id}", owner "${identity.owner}"; ${r.machines} machines, ${r.wolves} wolves, ${r.workspaces} workspaces)`);
          importedPack = true;
          for (const [w, h] of Object.entries(r.danglingHosts)) log(`hubd: import: wolf ${JSON.stringify(w)} named host ${JSON.stringify(h)}, which is not a registered host; imported with a bare machine entry for it`);
        }
      } else {
        const written = await writePack(opts.dataDir, pinSigning(applyToPack(undefined, reg, identity)), { expectRevision: 0 });
        log(`hubd: registry seeded (${reg.domains.length} domains, ${reg.wolves.length} wolves) into ${packFile(opts.dataDir)} (revision ${written.revision})`);
        wrote(written.revision, null);
      }
      writeCwd(cwd);
      curPack = await readPack(opts.dataDir);
      if (curPack) {
        reg = packToRegistry(curPack, cwd);
        regenNow(curPack);
        if (importedPack) wrote(curPack.revision, null);
      }
    } catch (e) {
      packError = (e as Error).message;
      log(`hubd: ERROR startup ${startup} into pack.yaml failed: ${packError}. Serving the existing state; registry writes are refused. To repair: fix pack.yaml by hand (or remove a half-written one) and restart hubd; if registry.json is gone, wolves will be refused until then.`);
    }
  })();
  /** Read the pack; a pack that turned invalid or unreadable at runtime is an engine_error (server side), not the caller's invalid_request. */
  const readDisk = async (): Promise<PackFile | undefined> => {
    try {
      return await readPack(opts.dataDir);
    } catch (e) {
      throw new HubError("engine_error", `pack.yaml is not usable (${(e as Error).message}); fix pack.yaml by hand and restart hubd`);
    }
  };
  function mutate<T>(fn: (draft: RegistryFile) => T, skipIfUnchanged = false): Promise<T> {
    const run = tail.then(async () => {
      if (packError) throw new HubError("engine_error", `pack.yaml is not usable (${packError}); fix pack.yaml by hand and restart hubd`);
      for (let attempt = 0; ; attempt++) {
        // Someone else (a pack route) may have written the pack since: follow disk. A pack deleted at runtime is never silently reset.
        const disk = await readDisk();
        if (disk && disk.revision !== curPack?.revision) {
          curPack = disk;
          reg = packToRegistry(disk, cwd);
        }
        if (!disk && curPack) throw new HubError("conflict", "pack.yaml disappeared; restore it and restart hubd");
        const draft = structuredClone(reg);
        const out = fn(draft);
        resync(draft);
        if (skipIfUnchanged && JSON.stringify(draft) === JSON.stringify(reg)) return out; // nothing changed: no write
        let written: PackFile;
        try {
          written = await writePack(opts.dataDir, pinSigning(applyToPack(curPack, draft, identity)), { expectRevision: curPack?.revision ?? 0 }); // if this throws, memory is untouched and still equals disk
        } catch (e) {
          if (e instanceof HubError && e.code === "conflict" && attempt === 0) continue; // a write landed between our read and write: re-read and retry once
          if (e instanceof HubError && e.code === "invalid_request" && /pack\.yaml (is not valid YAML|invalid)/.test(e.message)) throw new HubError("engine_error", `pack.yaml is not usable (${e.message}); fix pack.yaml by hand and restart hubd`);
          throw e;
        }
        const before = curPack?.revision ?? null;
        curPack = written;
        wrote(written.revision, before);
        // The machine-local sidecar follows the pack write; a failure is logged like a domains.yaml failure and retried on the next write.
        const nextCwd = cwdOf(draft);
        try {
          if (JSON.stringify(nextCwd) !== JSON.stringify(cwd)) writeCwd(nextCwd);
          cwd = nextCwd;
        } catch (e) {
          log(`hubd: wolf-cwd.json write failed (will retry on the next registry write): ${(e as Error).message}`);
        }
        reg = packToRegistry(written, nextCwd); // disk now has the new state: memory must follow it immediately
        regenNow(written);
        notify();
        return out;
      }
    });
    tail = run.catch(() => {});
    return run;
  }

  const items = (c: Collection, r: RegistryFile = reg): { name: string }[] =>
    c === "subscriptions" ? r.subscriptions.map((s) => ({ name: `${s.wolf}:${s.domain}`, ...s })) : (r[c] as { name: string }[]);
  const find = (c: Collection, name: string) => items(c).find((x) => x.name === name);
  /** THE wolf list: GET /v1/wolves and GET /v1/registry/wolves both return it (one projection of the pack, no second list). */
  const wolvesView = (): unknown[] => items("wolves").map((x) => strip2("wolves", x));
  const strip2 = (c: Collection, x: unknown) => (c === "subscriptions" ? { wolf: (x as { wolf: string }).wolf, domain: (x as { domain: string }).domain } : x);

  const parse = <T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, v: unknown): T => {
    const r = schema.safeParse(v);
    if (r.success) return r.data;
    throw bad(r.error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; "));
  };
  const checkWolf = (w: { name: string; host?: string; domains: string[] }, d: RegistryFile) => {
    if (!WolfIdSchema.safeParse(w.name).success) throw bad("wolf name is not a valid wolf id (lower-case letters, digits, hyphens)");
    if (w.host !== undefined && !d.hosts.some((h) => h.name === w.host)) throw bad(`unknown host ${w.host}`);
    for (const dom of w.domains) if (!d.domains.some((x) => x.name === dom)) throw bad(`unknown domain ${dom}`);
  };
  const conflict = (m: string) => new HubError("conflict", m);
  const notFound = (c: Collection, n: string) => new HubError("not_found", `${c.replace(/s$/, "")} ${n} not found`);

  const q = (v: unknown) => JSON.stringify(String(v).slice(0, 64)); // log-safe: escapes control characters, bounded
  /** Register one wolf from a worker link into `d`. */
  function upsertLinkWolf(d: RegistryFile, hostId: string, w: LinkWolf, mismatches?: { wolf: string; reported: string[]; granted: string[] }[]): "ok" | "retired" | "rejected" {
    const existing = d.wolves.find((x) => x.name === w.name);
    if (!existing) {
      log(`hubd: link ${hostId}: wolf ${q(w.name)} is not registered; refused (an operator must create it first)`);
      return "rejected";
    }
    if (existing.status === "retired") return "retired"; // never resurrect
    if (existing.host !== undefined && existing.host !== hostId) {
      // Whatever the other host's presence (laptops sleep): moving a wolf is an operator action.
      log(`hubd: link ${hostId}: wolf ${q(w.name)} belongs to host ${q(existing.host)}; refused`);
      return "rejected";
    }
    reportedFlags.set(w.name, { librarian: w.librarian === true, kbReadable: w.kbReadable === true || w.librarian === true, ...(w.color ? { color: w.color } : {}) });
    existing.host = hostId; // operator fields (domains, tiers, workspace, tools, status) are never written by the worker
    const reported = [...new Set(w.domains)].sort();
    const granted = [...new Set(existing.domains)].sort();
    if (JSON.stringify(reported) !== JSON.stringify(granted)) {
      log(`hubd: link ${hostId}: wolf ${q(w.name)} reports domains [${reported.map(q).join(", ")}] but the registry grants [${granted.map(q).join(", ")}]; registry wins`);
      mismatches?.push({ wolf: w.name, reported, granted });
    }
    return "ok";
  }
  const reportedFlags = new Map<string, { librarian: boolean; kbReadable: boolean; color?: string }>();
  const ensureHost = (d: RegistryFile, hostId: string) => {
    if (!d.hosts.some((h) => h.name === hostId)) d.hosts.push({ name: hostId });
  };

  function mutatePack<T>(fn: (cur: PackFile) => { next: PackFile | undefined; out: T } | Promise<{ next: PackFile | undefined; out: T }>, o: { check?: (cur: PackFile) => void } = {}): Promise<{ pack: PackFile; out: T; changed: boolean }> {
    const run = tail.then(async () => {
      if (packError) throw new HubError("engine_error", `pack.yaml is not usable (${packError}); fix pack.yaml by hand and restart hubd`);
      const disk = await readDisk();
      if (!disk) throw new HubError("not_found", "this hub has no pack yet");
      o.check?.(disk);
      const { next, out } = await fn(structuredClone(disk));
      if (!next) return { pack: disk, out, changed: false }; // nothing to change: no write, no revision
      const written = await writePack(opts.dataDir, pinSigning(next), { expectRevision: disk.revision });
      curPack = written;
      wrote(written.revision, disk.revision);
      reg = packToRegistry(written, cwd);
      regenNow(written);
      notify();
      return { pack: written, out, changed: true };
    });
    tail = run.catch(() => {});
    return run;
  }

  /**
   * THE retire implementation. Under the pack queue: precondition, then hand every open item (assignee or claim) of the wolf to `to`
   * (default the reserved assignee `owner`) through the work writer, THEN set status retired with one pack write (the commit point). A
   * failure midway leaves the pack unchanged and the wolf active; a retry is safe (already handed-over items are no longer the wolf's).
   * Retiring a retired wolf changes nothing.
   */
  async function retireWolf(name: string, o: { to?: string; by?: string; check?: (cur: PackFile) => void } = {}): Promise<{ pack: PackFile; reassigned: string[]; released: string[]; changed: boolean }> {
    const to = o.to ?? OWNER_ASSIGNEE;
    const r = await mutatePack(async (cur) => {
      const w = cur.wolves[name];
      if (!w) throw new HubError("not_found", `wolf ${name} not found`);
      if (w.status === "retired") return { next: undefined, out: { reassigned: [] as string[], released: [] as string[] } };
      if (to === name) throw bad("a wolf cannot hand its work to itself");
      if (to !== OWNER_ASSIGNEE && cur.wolves[to]?.status !== "active") throw bad(`reassignTo must be "${OWNER_ASSIGNEE}" or an active wolf, not ${JSON.stringify(to).slice(0, 60)}`);
      let moved: { reassigned: string[]; released: string[] };
      try {
        moved = await opts.handOff(name, to, o.by);
      } catch (e) {
        const detail = e instanceof HubError ? e.message : "internal error";
        throw new HubError("engine_error", `wolf ${name} is not retired: handing over its work failed (${detail}); retrying retire is safe`);
      }
      return { next: { ...cur, wolves: { ...cur.wolves, [name]: { ...w, status: "retired" as const } } }, out: moved };
    }, { check: o.check });
    return { pack: r.pack, ...r.out, changed: r.changed };
  }

  // A retired wolf serves nothing: its checkout rows go too (a retire is not undone, the wolf must be re-created).
  const retireAndPrune: Registry["retireWolf"] = async (name, o) => {
    const r = await retireWolf(name, o);
    await changeInstances((rows) => rows.filter((i) => i.wolf !== name));
    return r;
  };

  return {
    async applyHello(hostId, wolves) {
      if (!HOST_NAME.test(hostId)) throw bad("invalid host name");
      return mutate((d) => {
        ensureHost(d, hostId);
        const names = new Set(wolves.map((w) => w.name));
        const retired: string[] = [];
        const rejected: string[] = [];
        const domainMismatch: { wolf: string; reported: string[]; granted: string[] }[] = [];
        for (const w of wolves) {
          const r = upsertLinkWolf(d, hostId, w, domainMismatch);
          if (r === "retired") retired.push(w.name);
          else if (r === "rejected") rejected.push(w.name);
        }
        // Wolves the hub had on this host but the hello omits: host cleared, entry kept.
        for (const w of d.wolves) if (w.host === hostId && !names.has(w.name)) { delete w.host; reportedFlags.delete(w.name); }
        return { retired, rejected, domainMismatch };
      }, true);
    },
    setInstances(hostId, list) {
      if (!HOST_NAME.test(hostId)) throw bad("invalid host name");
      const seenAt = new Date().toISOString();
      const mine: RegistryInstance[] = list.map((i) => ({ ...i, id: `${hostId}:${i.wolf}:${i.workspace}`, host: hostId, seenAt }));
      return changeInstances((rows) => [...rows.filter((r) => r.host !== hostId), ...mine]);
    },
    instances: () => instanceRows.map((r) => ({ ...r })),
    addWolf: (hostId, wolf) =>
      mutate((d) => {
        ensureHost(d, hostId);
        return upsertLinkWolf(d, hostId, wolf);
      }, true),
    removeWolf: (hostId, name) =>
      mutate((d) => {
        const w = d.wolves.find((x) => x.name === name);
        if (w && w.host === hostId) { delete w.host; reportedFlags.delete(name); }
      }, true).then(() => changeInstances((rows) => rows.filter((r) => !(r.host === hostId && r.wolf === name)))),
    kbFlags: (name) => reportedFlags.get(name) ?? { librarian: false, kbReadable: false },
    wolvesView,
    list: (c) => (c === "wolves" ? wolvesView() : items(c).map((x) => strip2(c, x))),
    get(c, name) {
      const x = find(c, name);
      if (!x) throw notFound(c, name);
      return strip2(c, x);
    },
    create: (c, body) =>
      mutate((d) => {
        if (c === "hosts") {
          const h = parse(RegistryHostSchema, body);
          if (!HOST_NAME.test(h.name)) throw bad("invalid host name");
          if (d.hosts.some((x) => x.name === h.name)) throw conflict(`host ${h.name} exists`);
          d.hosts.push(strip(h));
          return h;
        }
        if (c === "wolves") {
          // A new wolf is always active; a `status` in the body is refused (retire has its own route).
          if (body && typeof body === "object" && "status" in body) throw bad("status cannot be set on create (new wolves are active; use retire)");
          const w = strip(parse(RegistryWolfSchema, body));
          checkWolf(w, d);
          if (d.wolves.some((x) => x.name === w.name)) throw conflict(`wolf ${w.name} exists`);
          d.wolves.push(w); // the entry only: no provisioning
          return w;
        }
        if (c === "domains") {
          const dom = strip(parse(RegistryDomainSchema, body));
          assertValidDomainName(dom.name);
          // New domains are stricter than the legacy rule: work ids cannot hold a hyphen in the domain.
          if (!NEW_DOMAIN_NAME.test(dom.name)) throw bad(`invalid domain name "${dom.name}" (lower-case letters and digits only, 1-32 chars)`);
          if (d.domains.some((x) => x.name === dom.name)) throw conflict(`domain ${dom.name} exists`);
          makeDomainFolder(hubRoots(opts.dataDir).kbBase, dom.name);
          d.domains.push({ ...dom, created: dom.created ?? today() });
          return d.domains.at(-1);
        }
        const s = parse(RegistrySubscriptionSchema, body);
        const w = d.wolves.find((x) => x.name === s.wolf);
        if (!w) throw new HubError("not_found", `wolf ${s.wolf} not found`);
        if (!d.domains.some((x) => x.name === s.domain)) throw bad(`unknown domain ${s.domain}`);
        if (w.domains.includes(s.domain)) throw conflict(`${s.wolf} is already subscribed to ${s.domain}`);
        w.domains.push(s.domain);
        return s;
      }),
    update: (c, name, body) =>
      mutate((d) => {
        if (c === "subscriptions") throw bad("subscriptions cannot be updated; delete and create");
        const list = d[c] as { name: string }[];
        const i = list.findIndex((x) => x.name === name);
        if (i < 0) throw notFound(c, name);
        const schema = c === "hosts" ? RegistryHostSchema : c === "wolves" ? RegistryWolfSchema : RegistryDomainSchema;
        const merged = strip(parse(schema, { ...list[i], ...body, name }));
        if (c === "hosts" && !HOST_NAME.test(name)) throw bad("invalid host name");
        if (c === "wolves") {
          const w = merged as { name: string; host?: string; domains: string[] };
          if (body.host !== undefined && !d.hosts.some((h) => h.name === w.host)) throw bad(`unknown host ${w.host}`);
          for (const dom of body.domains ? w.domains : []) if (!d.domains.some((x) => x.name === dom)) throw bad(`unknown domain ${dom}`);
        }
        list[i] = merged as { name: string };
        return merged;
      }),
    remove: (c, name) =>
      mutate((d) => {
        if (c === "subscriptions") {
          const [wn, dn] = name.split(":");
          const w = d.wolves.find((x) => x.name === wn);
          if (!w || !w.domains.includes(dn ?? "")) throw notFound(c, name);
          w.domains = w.domains.filter((x) => x !== dn);
          return name;
        }
        const list = d[c] as { name: string }[];
        const i = list.findIndex((x) => x.name === name);
        if (i < 0) throw notFound(c, name);
        if (c === "wolves") {
          const held = opts.heldBy?.(name) ?? [];
          if (held.length) throw conflict(`wolf ${name} still holds ${held.length} claim(s); retire it first (retire releases them)`);
        }
        if (c === "hosts" && d.wolves.some((w) => w.host === name)) throw conflict(`host ${name} still has wolves`);
        if (c === "domains") {
          const subs = d.wolves.filter((w) => w.domains.includes(name)).map((w) => w.name);
          // The KB folder and its entries are left in place on delete.
          if (subs.length) throw new HubError("conflict", `domain ${name} still has subscribers: ${subs.join(", ")}`, { wolves: subs.join(", ") });
        }
        list.splice(i, 1);
        return name;
      }).then(async (n) => {
        // A removed host or wolf leaves no instance rows behind.
        if (c === "hosts") await changeInstances((rows) => rows.filter((r) => r.host !== name));
        if (c === "wolves") await changeInstances((rows) => rows.filter((r) => r.wolf !== name));
        return n;
      }),
    retireWolf: retireAndPrune,
    async retire(name) {
      const r = await retireAndPrune(name);
      const wolf = (reg.wolves.find((w) => w.name === name) ?? { name, domains: [], tools: [], status: "retired" }) as unknown;
      return { wolf, released: r.released };
    },
    isRetired: (name) => (reg.wolves.find((w) => w.name === name)?.status === "retired"),
    mutatePack,
    readPack: () => tail.then(() => readDisk()),
    heldItems: (wolf) => opts.heldBy?.(wolf) ?? [],
    rolesOf: (wolf) => (curPack && Object.hasOwn(curPack.wolves, wolf) ? curPack.wolves[wolf]!.roles : undefined),
    onChange(l) {
      changeListeners.add(l);
      return () => void changeListeners.delete(l);
    },
    idle: () => tail.then(() => {}),
  };
}

/**
 * Retire hand-over, run INSIDE the hub work writer queue. LOCK ORDER: pack queue (registry.mutatePack) first, then the work writer queue
 * (this runs in `writeWork`); nothing takes them in the other order, so they cannot deadlock.
 *  - there are no claims to release (the holder is gone, F7-4); `released` is always empty and stays on the wire for compatibility;
 *  - every OPEN item assigned to the wolf goes to `to` (the reserved assignee `owner` by default; work.assigned). Finished items keep their assignee.
 * Both steps use one actor, `by`: the operator who called retire (`system` when none). An item that fails aborts with an engine_error
 * naming it; items already handed over stay handed over and a retry skips them.
 */
export function handOffWolfWork(roots: KbRoots, wolf: string, to: string, by = "system"): { reassigned: string[]; released: string[] } {
  const mine = [...loadWorkState(roots).values()].filter((i) => i.assignee === wolf);
  const reassigned: string[] = [];
  const released: string[] = [];
  for (const item of mine) {
    const id = item.id as string;
    const open = !item.graduated && !isCompleteStage(String(item.stage));
    try {
      if (open && item.assignee === wolf) {
        applyPatchOps(roots, id, [{ op: "assign", to }], { knownWolf: () => {} });
        reassigned.push(id);
      }
    } catch (e) {
      throw new HubError("engine_error", `${id}: ${e instanceof HubError ? e.message : (e as Error).message}`);
    }
  }
  return { reassigned, released };
}
