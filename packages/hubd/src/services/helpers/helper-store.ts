import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { helperTokenSealContext, keyFingerprint, seal } from "@wolfpack/client/runtime";
import type { HelperEnrolBody, HelperStatusBody } from "@wolfpack/protocol/helper-link";
import type { HelperRefusalCode, ServiceBlock } from "@wolfpack/protocol";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import type { BlockList } from "./helper-blocks.js";
import { addWish, type Accepted, type Flight, type Held, type Wish } from "./helper-changes.js";

const ENROL_CODE_TTL_MS = 10 * 60_000;

export interface HelperRecord {
  helperId: string;
  hostId: string;
  publicKey: string;
  fingerprint: string;
  tokenHash: string;
  hubKey: string;
  wolves: HelperEnrolBody["wolves"];
  enrolledAt: number;
  keyChanged?: true;
  version: number;
  wishes: Wish[];
  flight?: Flight;
  waiting: Accepted[];
  unknown: Accepted[];
  held: Held[];
  seen: string[];
  blocks: BlockList;
  wantedBlocks?: BlockList;
  wantedAt?: number;
  refusedBlocks?: { list: string; code: HelperRefusalCode; retryAt?: number };
  blocksStuck?: true;
  blocksSkipped?: ServiceBlock[];
  status?: HelperStatusBody & { at: number };
  refusedOff?: { user: string; service: string; tool: string; code: HelperRefusalCode }[];
  versionBack?: true;
  statusBehind?: boolean;
  unheard?: true;
  /** Keys taken over from an earlier record, until a status says which of them the computer still holds. */
  adopted?: { user: string; service: string }[];
  formerly?: string[];
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const parseRecord = (text: string): HelperRecord => {
  const r = JSON.parse(text) as HelperRecord;
  const lists = [r.wolves, r.wishes, r.waiting, r.unknown, r.held, r.seen, r.blocks];
  if (!lists.every(Array.isArray) || !Number.isInteger(r.version) || typeof r.tokenHash !== "string") throw new Error("unexpected shape");
  return r;
};

export type HelperStore = ReturnType<typeof createHelperStore>;

export function createHelperStore(dataDir: string, now: () => number = Date.now, fs: SyncFilePort = createSyncFilePort()) {
  const root = join(dataDir, "helpers");
  const codes = join(root, "codes");
  const records = join(root, "records");
  const revoked = join(root, "revoked");
  const tokens = join(root, "tokens");
  const privateDir = (dir: string) => {
    for (const d of [root, dir]) {
      fs.mkdir(d, { recursive: true, mode: 0o700 });
      fs.chmod(d, 0o700);
    }
  };
  const write = (dir: string, name: string, text: string) => {
    privateDir(dir);
    fs.replaceFsync(join(dir, name), text, 0o600);
    fs.syncDir(dir);
  };
  const names = (dir: string) => (fs.exists(dir) ? fs.list(dir).filter((n) => !n.endsWith(".tmp")) : []);

  const read = (helperId: string): HelperRecord | undefined => {
    try {
      const text = fs.read(join(records, helperId));
      return text === undefined ? undefined : parseRecord(text);
    } catch {
      console.error(`hubd: the record of helper ${helperId} cannot be read`);
      return undefined;
    }
  };
  const marked = (helperId: string) => {
    try {
      return fs.read(join(revoked, helperId)) !== undefined;
    } catch {
      return true;
    }
  };
  const all = () => names(records).flatMap((id) => read(id) ?? []);
  // A later heard record of the host replaces any, revoked or not; a later unheard one that is not revoked an unheard one.
  const enrolledBefore = (r: HelperRecord, of: HelperRecord[]) =>
    of.some((o) => o.hostId === r.hostId && o.enrolledAt > r.enrolledAt && (!o.unheard || (r.unheard && !marked(o.helperId))));
  const notInForce = (helperId: string, of = all()) => {
    if (marked(helperId)) return true;
    const record = of.find((r) => r.helperId === helperId);
    return record !== undefined && enrolledBefore(record, of);
  };
  const active = () => {
    const records = all();
    const live = records.filter((r) => !marked(r.helperId) && !enrolledBefore(r, records));
    const heard = new Set(live.flatMap((r) => (r.unheard ? [] : [r.hostId])));
    return live.filter((r) => !r.unheard || !heard.has(r.hostId));
  };
  const save = (record: HelperRecord) => write(records, record.helperId, JSON.stringify(record));
  const revoke = (helperId: string, by = ""): boolean => {
    if (!names(records).includes(helperId)) return false;
    if (!marked(helperId)) write(revoked, helperId, by);
    return true;
  };
  const lastHeard = (hostId: string) =>
    all()
      .filter((r) => r.hostId === hostId && !r.unheard)
      .sort((a, b) => a.enrolledAt - b.enrolledAt)
      .at(-1);
  const revokeSuperseded = (hostId: string) => {
    const last = lastHeard(hostId);
    for (const r of all()) if (last && r.hostId === hostId && r.enrolledAt < last.enrolledAt) revoke(r.helperId, last.helperId);
  };

  return {
    read,
    active,
    all,
    unreadableIds: () => names(records).filter((id) => read(id) === undefined),
    save,
    revoke,
    revokeSuperseded,
    notInForce,
    lastHeard,
    replacedByOther: (helperId: string) => ![undefined, ""].includes(fs.read(join(revoked, helperId))),
    unreadable: (helperId: string) => names(records).includes(helperId) && read(helperId) === undefined,
    // Its host is unknown, so no new enrolment can tell whether it replaces this one.
    unreadableInForce: () => names(records).find((id) => !marked(id) && read(id) === undefined),

    mintCode(hostId: string): { code: string; expiresAt: number } {
      for (const name of names(codes)) {
        const text = fs.read(join(codes, name));
        if (text !== undefined && (JSON.parse(text) as { hostId: string }).hostId === hostId) fs.remove(join(codes, name));
      }
      const code = randomBytes(12).toString("hex").match(/.{6}/g)!.join("-");
      const expiresAt = now() + ENROL_CODE_TTL_MS;
      write(codes, sha(code), JSON.stringify({ hostId, expiresAt }));
      return { code, expiresAt };
    },

    useCode(code: string, hostId: string): boolean {
      const given = sha(code);
      let found: string | undefined;
      for (const name of names(codes)) if (sameHash(name, given)) found = name;
      if (!found) return false;
      const file = join(codes, found);
      const stored = JSON.parse(fs.read(file) ?? "null") as { hostId: string; expiresAt: number } | null;
      if (!stored || stored.hostId !== hostId) return false;
      try {
        fs.unlink(file);
      } catch {
        return false;
      }
      return stored.expiresAt > now();
    },

    async enrol(body: HelperEnrolBody, hubKey: string): Promise<{ sealedToken: string; replaced: string[] } | undefined> {
      const fingerprint = await keyFingerprint(body.publicKey);
      const token = randomBytes(32).toString("base64url");
      const sealedToken = await seal(body.publicKey, { ...helperTokenSealContext(body), key: token, issuedAt: now() }).catch(() => undefined);
      if (sealedToken === undefined || body.helperId.endsWith(".tmp") || names(records).includes(body.helperId)) return undefined;
      const replaced = active().filter((r) => r.hostId === body.hostId && !r.unheard);
      const ofHost = all().filter((r) => r.hostId === body.hostId);
      const uncalled = ofHost.filter((r) => r.unheard && !marked(r.helperId)).sort((a, b) => a.enrolledAt - b.enrolledAt);
      const same = uncalled.filter((r) => r.publicKey === body.publicKey);
      const formerly = [...new Set(same.flatMap((r) => [...(r.formerly ?? []), r.helperId]))];
      const last = lastHeard(body.hostId);
      const record: HelperRecord = {
        helperId: body.helperId,
        hostId: body.hostId,
        publicKey: body.publicKey,
        fingerprint,
        tokenHash: sha(token),
        hubKey,
        wolves: body.wolves,
        // Later than every record of the host also when the clock went back: this order decides which is in force.
        enrolledAt: Math.max(now(), ...ofHost.map((r) => r.enrolledAt + 1)),
        ...(last && last.publicKey !== body.publicKey ? { keyChanged: true } : {}),
        version: 0,
        wishes: [],
        waiting: [],
        unknown: [],
        held: [],
        seen: [],
        blocks: [],
        unheard: true,
        ...(formerly.length ? { formerly } : {}),
      };
      const users = new Set(body.wolves.map((w) => w.user));
      for (const wish of same.flatMap((r) => r.wishes)) if (wish.narrow && users.has(wish.user)) addWish(record, wish);
      // Before any older one is revoked: a crash keeps what it was asked to take away.
      save(record);
      write(tokens, sha(token), body.helperId);
      revokeSuperseded(body.hostId);
      return { sealedToken, replaced: replaced.map((r) => r.helperId) };
    },

    authenticate(token: string): HelperRecord | undefined {
      const hash = sha(token);
      const helperId = fs.read(join(tokens, hash));
      if (helperId === undefined) return undefined;
      const records = all();
      if (notInForce(helperId, records)) return undefined;
      const record = records.find((r) => r.helperId === helperId);
      return record && sameHash(record.tokenHash, hash) ? record : undefined;
    },
  };
}
