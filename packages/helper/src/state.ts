import { generateMachineKeyPair } from "@wolfpack/client/runtime";
import { HelperRefusalCodeSchema, ToolAskIdSchema } from "@wolfpack/protocol";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Config } from "./config.js";
import { isPrivate } from "./platform.js";
import {
  AddressSchema,
  BlockSchema,
  canonicalJson,
  HashSchema,
  HeaderSchema,
  IdSchema,
  MAX_STATEMENT_BYTES,
  RuleSchema,
  ServiceSchema,
  type Statement,
  StatementSchema,
  UserSchema,
  WolvesSchema,
} from "./statement.js";

export const statementOf = ({ statement }: { statement: string }): Statement => StatementSchema.parse(JSON.parse(statement));

const readable = (statement: string): boolean => {
  try {
    statementOf({ statement });
    return true;
  } catch {
    return false;
  }
};

export const MAX_MARKED = 4096;
export const MAX_HEARD = 256;

const WaitingSchema = z.strictObject({
  statement: z.string().refine(readable),
  signature: z.string(),
  sealed: z.string().optional(),
  keyHash: HashSchema.optional(),
});

export const MAX_APPROVALS = 100;

const ApprovalSchema = z.strictObject({ id: ToolAskIdSchema, statement: z.string().refine(readable), signature: z.string() });

const OutcomeSchema = z.strictObject({
  changeId: IdSchema,
  outcome: z.enum(["applied", "waiting", "refused"]),
  code: HelperRefusalCodeSchema.optional(),
  expiresAt: z.number(),
  sent: z.boolean(),
});

const StateSchema = z.strictObject({
  format: z.literal(2),
  helperId: IdSchema,
  version: z.number().int().nonnegative(),
  used: z.array(IdSchema),
  users: z.array(
    z.strictObject({
      user: UserSchema,
      wolves: WolvesSchema,
      services: z.array(
        z.strictObject({
          service: ServiceSchema,
          connection: z.strictObject({
            kind: ServiceSchema,
            key: z.string().min(1),
            address: AddressSchema,
            header: HeaderSchema,
            privateOrigin: z.string().optional(),
            sealedSha256: HashSchema.optional(),
          }),
          rules: z.array(RuleSchema),
        }),
      ),
    }),
  ),
  blocks: z.array(BlockSchema),
  marked: z.array(HashSchema).max(MAX_MARKED).optional(),
  heard: z.array(HashSchema).max(MAX_HEARD).optional(),
  waiting: z.array(WaitingSchema),
  boundTo: z.string(),
  localDisconnects: z.array(z.strictObject({ user: UserSchema, service: ServiceSchema, at: z.number() })),
  outcomes: z.array(OutcomeSchema).optional(),
  approvals: z.array(ApprovalSchema).max(MAX_APPROVALS).optional(),
});
const LoadSchema = StateSchema.extend({ waiting: z.array(z.unknown()) });
export type State = z.infer<typeof StateSchema>;

export type Loaded = { ok: true; state: State; privateKey: Uint8Array; publicKey: string; unreadable: number } | { ok: false; reason: string };

export function boundTo({ hostId, helperId, hubKey, wolves }: Config): string {
  const list = wolves.map((w) => ({ user: w.user, wolfIds: [...w.wolfIds].sort() })).sort((a, b) => (a.user < b.user ? -1 : 1));
  const key = hubKey.export({ type: "spki", format: "der" }).toString("base64url");
  return createHash("sha256")
    .update(canonicalJson({ hostId, helperId, key, wolves: list }))
    .digest("hex");
}

export function settle(state: State, bound: string, now: number): State {
  const waiting = state.boundTo === bound ? state.waiting.filter((w) => statementOf(w).expiresAt > now) : [];
  return { ...state, boundTo: bound, waiting };
}

const stateFile = (dir: string) => join(dir, "state.json");
const keyFile = (dir: string) => join(dir, "machine-key.pk8");
const spareFile = (dir: string) => join(dir, "state.spare");
// One change grows the state by no more than its statement, stored as a JSON string while it waits.
const SPARE_ROOM = 2 * MAX_STATEMENT_BYTES + 64 * 1024;

export function loadState(dir: string, helperId?: string): Loaded {
  const refuse = (reason: string): Loaded => ({ ok: false, reason });
  try {
    if (!isPrivate(dir, "dir")) return refuse("state folder is not private to the helper");
    if (!isPrivate(stateFile(dir), "file") || !isPrivate(keyFile(dir), "file")) return refuse("state files are not private to the helper");
  } catch {
    return refuse("state is missing");
  }
  let state: State;
  let unreadable = 0;
  try {
    const found = LoadSchema.parse(JSON.parse(readFileSync(stateFile(dir), "utf8")));
    const waiting = found.waiting.flatMap((entry) => WaitingSchema.safeParse(entry).data ?? []);
    unreadable = found.waiting.length - waiting.length;
    state = { ...found, waiting };
  } catch {
    return refuse("state is corrupt or of an unknown format");
  }
  if (helperId !== undefined && state.helperId !== helperId) return refuse("state belongs to another helper");
  try {
    const privateKey = readFileSync(keyFile(dir));
    const key = createPrivateKey({ key: privateKey, format: "der", type: "pkcs8" });
    if (key.asymmetricKeyType !== "x25519") return refuse("private key is corrupt");
    return { ok: true, state, privateKey, publicKey: createPublicKey(key).export({ format: "jwk" }).x as string, unreadable };
  } catch {
    return refuse("private key is corrupt");
  }
}

export function writeDurably(path: string, data: string | Uint8Array): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function syncFolder(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function withSpare<T>(dir: string, act: (fd: number) => T): T {
  const fd = openSync(spareFile(dir), constants.O_RDWR | constants.O_CREAT, 0o600);
  try {
    fchmodSync(fd, 0o600);
    return act(fd);
  } finally {
    closeSync(fd);
  }
}

/** Fills the file the next save overwrites, so that a full disk cannot stop it. False: it has too little room. */
export function makeSpare(dir: string, state: State): boolean {
  const want = Buffer.byteLength(JSON.stringify(state)) + SPARE_ROOM;
  try {
    withSpare(dir, (fd) => {
      let size = fstatSync(fd).size;
      const zeros = Buffer.alloc(64 * 1024);
      while (size < want) size += writeSync(fd, zeros, 0, Math.min(zeros.length, want - size), size);
      fsyncSync(fd);
      syncFolder(dir);
    });
    return true;
  } catch {
    return false;
  }
}

/** Throws if the state was not saved. Returns whether there is a spare for the next save. */
export function saveState(dir: string, state: State): boolean {
  const data = Buffer.from(JSON.stringify(state));
  withSpare(dir, (fd) => {
    writeFileSync(fd, data);
    ftruncateSync(fd, data.length);
    fsyncSync(fd);
  });
  renameSync(spareFile(dir), stateFile(dir));
  syncFolder(dir);
  return makeSpare(dir, state);
}

export async function initState(dir: string, helperId: string): Promise<string> {
  if (!existsSync(dir)) {
    mkdirSync(dir);
    chmodSync(dir, 0o700);
  }
  if (!isPrivate(dir, "dir")) throw new Error(`${dir} is not private to this user`);
  if (existsSync(stateFile(dir)) || existsSync(keyFile(dir))) throw new Error(`${dir} already holds state; init never replaces it`);
  const { publicKey, privateKeyPkcs8 } = await generateMachineKeyPair();
  writeDurably(keyFile(dir), privateKeyPkcs8);
  saveState(dir, { format: 2, helperId, version: 0, used: [], users: [], blocks: [], waiting: [], boundTo: "", localDisconnects: [] });
  return publicKey;
}
