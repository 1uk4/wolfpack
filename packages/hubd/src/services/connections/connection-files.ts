import { dirname, join } from "node:path";
import {
  CatalogueToolSchema,
  ConnectionChangeIdSchema,
  ConnectionSchema,
  ToolRuleSchema,
  WolfConnectionKeySchema,
  type CatalogueTool,
  type Connection,
  type WolfConnectionKey,
} from "@wolfpack/protocol";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { HubError } from "../../server/errors.js";
import { parseToolAsks, type StoredToolAsk } from "./tool-asks.js";

export type StoredConnection = Omit<Connection, "wolf" | "keyPending" | "signInPending"> & {
  hasKey: boolean;
  allow: { tool: string; hash: string }[];
  /** Ask-first rules, never also in `allow`; written only when there are any, so a hub that predates them refuses the file and allows nothing. */
  ask?: { tool: string; hash: string }[];
  capturedAt: string | null;
  omitted?: number;
  seedRules?: true;
  pending?: { kind: PendingKind; changeId: string; privateOrigin?: string; seq: number; revokeAll?: true };
  signingOut?: { changeId: string; seq: number };
  helperId?: string;
};

const PENDING_KINDS = ["key", "disconnect", "sign_in_start", "sign_in_finish"] as const;
type PendingKind = (typeof PENDING_KINDS)[number];
export const isSealedKind = (kind: PendingKind) => kind === "key" || kind === "sign_in_finish";

export type WolfState = { key?: WolfConnectionKey; usedChangeIds: string[]; seq: number; connections: StoredConnection[] };

const need = (ok: boolean) => {
  if (!ok) throw new Error("unexpected shape");
};

function parseState(wolf: string, raw: unknown): WolfState {
  const s = raw as WolfState;
  need(Array.isArray(s.usedChangeIds) && Number.isInteger(s.seq) && Array.isArray(s.connections));
  if (s.key) WolfConnectionKeySchema.parse(s.key);
  for (const id of s.usedChangeIds) ConnectionChangeIdSchema.parse(id);
  for (const c of s.connections) {
    c.auth ??= "key";
    const { hasKey, allow, ask, capturedAt, omitted, seedRules, pending, signingOut, helperId, ...rest } = c;
    need(rest.runsOn !== "helper" || typeof helperId === "string");
    need(rest.auth === "oauth" || rest.keyHeader !== undefined);
    if (signingOut) {
      need(Number.isInteger(signingOut.seq));
      ConnectionChangeIdSchema.parse(signingOut.changeId);
    }
    ConnectionSchema.parse({ ...rest, wolf, keyPending: false });
    need(typeof hasKey === "boolean" && (capturedAt === null || typeof capturedAt === "string"));
    need(omitted === undefined || Number.isInteger(omitted));
    need(seedRules === undefined || seedRules === true);
    for (const r of allow) ToolRuleSchema.parse({ ...r, mode: "allow" });
    for (const r of ask ?? []) ToolRuleSchema.parse({ ...r, mode: "ask" });
    if (pending) {
      need(PENDING_KINDS.includes(pending.kind) && Number.isInteger(pending.seq));
      ConnectionChangeIdSchema.parse(pending.changeId);
    }
  }
  return s;
}

export function createConnectionFiles(dataDir: string, fs: SyncFilePort = createSyncFilePort()) {
  const root = join(dataDir, "connections");
  const sealedRoot = join(dataDir, "connections-sealed");
  const privateDir = (dir: string) => {
    const made = !fs.exists(dir);
    fs.mkdir(dir, { recursive: true, mode: 0o700 });
    fs.chmod(dir, 0o700);
    if (made) fs.syncDir(dirname(dir));
  };
  const remove = (path: string, how: (path: string) => void = fs.remove) => {
    if (!fs.exists(path)) return;
    how(path);
    fs.syncDir(dirname(path));
  };
  const write = (dir: string, name: string, text: string) => {
    if (dirname(dir) === root) privateDir(root);
    privateDir(dir);
    const path = join(dir, name);
    try {
      fs.replaceFsync(path, text, 0o600);
      fs.syncDir(dir);
    } catch (e) {
      fs.remove(`${path}.tmp`);
      throw e;
    }
  };
  const read = <T>(path: string, parse: (raw: unknown) => T): T | undefined => {
    try {
      const text = fs.read(path);
      return text === undefined ? undefined : parse(JSON.parse(text));
    } catch (e) {
      console.error(`hubd: ${path} is unreadable (${e instanceof Error ? e.name : "error"})`);
      throw new HubError("engine_error", "stored connection state is unreadable; fix or remove it on the hub");
    }
  };
  const toolsName = (id: string) => `tools-${id}.json`;
  return {
    readAsks: () => read(join(root, "asks.json"), parseToolAsks) ?? [],
    writeAsks: (asks: StoredToolAsk[]) => write(root, "asks.json", JSON.stringify({ asks })),
    wolves: (): string[] => (fs.exists(root) ? fs.listDirs(root) : []),
    readState: (wolf: string) => read(join(root, wolf, "state.json"), (raw) => parseState(wolf, raw)),
    writeState: (wolf: string, state: WolfState) => write(join(root, wolf), "state.json", JSON.stringify(state)),
    readTools: (wolf: string, id: string): CatalogueTool[] => read(join(root, wolf, toolsName(id)), (raw) => CatalogueToolSchema.array().parse(raw)) ?? [],
    writeTools: (wolf: string, id: string, tools: CatalogueTool[]) => write(join(root, wolf), toolsName(id), JSON.stringify(tools)),
    removeTools: (wolf: string, id: string) => remove(join(root, wolf, toolsName(id))),
    toolIds: (wolf: string): string[] => (fs.exists(join(root, wolf)) ? fs.list(join(root, wolf)).flatMap((n) => /^tools-(.+)\.json$/.exec(n)?.[1] ?? []) : []),
    removeWolf: (wolf: string) => {
      need(/^[^./\\]+$/.test(wolf));
      remove(join(root, wolf), fs.removeTree);
    },
    sealedNames: (): string[] => (fs.exists(sealedRoot) ? fs.list(sealedRoot).filter((n) => /^[^.]+\../.test(n)) : []),
    readSealed: (wolf: string, changeId: string) => fs.read(join(sealedRoot, `${wolf}.${changeId}`)),
    writeSealed: (wolf: string, changeId: string, sealed: string) => write(sealedRoot, `${wolf}.${changeId}`, sealed),
    removeSealed: (name: string) => remove(join(sealedRoot, name)),
  };
}
