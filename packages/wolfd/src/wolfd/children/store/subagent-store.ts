/**
 * Subagent records and each child's ledger (the registry file is child-store-file.ts) (`<den>/wolfd/ledgers/<child>.jsonl`, one
 * entry per line, appended).
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, closeSync, fstatSync, ftruncateSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { LedgerEntrySchema, type LedgerEntry, type SubagentState } from "@wolfpack/protocol";
import type { Workspace } from "@wolfpack/workspaces";

/** A message waiting to reach the parent thread (a result, a question, a failure). Kept until the parent took it. */
export interface Delivery {
  /** Orders deliveries across children of one parent. */
  n: number;
  /** Embedded in the steer text, so the parent side can tell it already took this one (exactly-once across a crash). */
  id: string;
  text: string;
  /** A Stop hit the parent while this waited: not delivered until the parent gets another turn. */
  held?: true;
}

export interface ChildRecord {
  /** Thread id. */
  id: string;
  conversationId: string;
  /** The parked task that owns the child's conversation. */
  ownerTaskId: string;
  parentThreadId: string;
  agent: string;
  /** The child's name (thread title): unique among its parent's children, the handle `subagent_message` uses. */
  name: string;
  brief: string;
  tier: string;
  cwd: string;
  isolation: "worktree" | "none";
  /** The child's own worktree (isolation worktree): its branch is what ticket 8 merges. */
  workspace?: Workspace;
  /** Set when the finished child's clean, fully merged worktree was removed automatically (nothing unique in it): a resume recreates it from the parent tip. Absent after a merge or an explicit abandon. */
  workspaceCleaned?: Workspace;
  abandoned?: boolean;
  /** The git working dir this writer holds in the writer guard until it is done; re-acquired after a restart. */
  guardDir?: string;
  state: SubagentState;
  startedAt: string;
  /** Start of the current run (the spawn, or the latest resume): the elapsed time a result reports. */
  runStartedAt: string;
  finishedAt?: string;
  step?: string;
  tokens: number;
  /** The work item this child serves. */
  taskId?: string;
  /** Set and persisted before a resume is submitted: the parent's message count then. Tells recover() whether the submit landed. */
  resuming?: { at: number; took?: number };
  /** Set while `queued`: orders the queue (FIFO) across spawns and queued resumes. */
  queuedSeq?: number;
  /**
   * Messages for a queued child, submitted when its slot comes (after the brief for a child that never ran). On an ended
   * child: the owner's messages it never read, delivered by the next resume.
   */
  pending?: string[];
  /**
   * Which entries of `pending` the owner typed (their /<skill> is expanded at delivery). `of` is the list the indexes
   * were written for: any other list (an older wolfd changed `pending` and kept this) means none of it is the owner's.
   */
  pendingOwner?: { of: string[]; at: number[] };
  /** The commit a worktree was cut from (unmerged commits of a home child are counted against it). */
  base?: string;
  /** The main checkout's HEAD, uncommitted-file count and hash of them at the last look: a change since is reported. */
  mainWatch?: { path: string; head: string; count: number; hash: string };
  /** A warning that the main checkout changed, kept until it is delivered with a result. */
  mainWarning?: string;
  /** The brief as the parent wrote it, when `brief` is the rewritten one. */
  originalBrief?: string;
  /** A merge into the feature branch has been tried since the child last ran: a restart or a late finish does not repeat it. */
  mergeTried?: true;
  /** A conflict-resolving worker: the child (record id) whose branch it rebases; when it finishes that branch is merged again. */
  resolves?: string;
  /** Who is stopping it, set while the abort is in flight. */
  stopping?: "parent" | "owner";
  outbox: Delivery[];
}

const ledgerDir = (den: string) => join(den, "wolfd", "ledgers");
const ledgerFile = (den: string, id: string) => join(ledgerDir(den), `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`);

/**
 * A child's ledger. A torn LAST line (a crash mid-append) is dropped; any other bad line, or an unreadable file, moves the
 * file aside (`.corrupt-<ts>`, reported through `onError`) and the ledger starts empty. Never throws.
 */
export function readLedger(den: string, id: string, onError?: (e: unknown) => void): LedgerEntry[] {
  const file = ledgerFile(den, id);
  const aside = (cause: string): LedgerEntry[] => {
    const to = `${file}.corrupt-${Date.now()}`;
    try {
      renameSync(file, to);
      onError?.(new Error(`ledger ${file} was unreadable (${cause}); moved to ${to}`));
    } catch (e) {
      onError?.(new Error(`ledger ${file} is unreadable (${cause}) and cannot be moved aside: ${e instanceof Error ? e.message : String(e)}`));
    }
    return [];
  };
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    return aside(e instanceof Error ? e.message : String(e));
  }
  const lines = raw.split("\n").filter((l) => l.trim());
  const out: LedgerEntry[] = [];
  for (const [i, line] of lines.entries()) {
    let entry: LedgerEntry | undefined;
    try {
      const r = LedgerEntrySchema.safeParse(JSON.parse(line));
      if (r.success) entry = r.data;
    } catch {
      /* bad line */
    }
    if (entry) out.push(entry);
    else if (i === lines.length - 1) break;
    else return aside(`line ${i + 1} is not a ledger entry`);
  }
  return out;
}

/** A crash can leave a torn last line with no newline: cut the file back to the last newline (reads only the tail, in chunks). */
function dropTornTail(file: string): void {
  let fd: number;
  try {
    fd = openSync(file, "r+");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return;
    const buf = Buffer.alloc(4096);
    readSync(fd, buf, 0, 1, size - 1);
    if (buf[0] === 0x0a) return;
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - buf.length);
      readSync(fd, buf, 0, end - start, start);
      const at = buf.subarray(0, end - start).lastIndexOf(0x0a);
      if (at >= 0) return ftruncateSync(fd, start + at + 1);
      end = start;
    }
    ftruncateSync(fd, 0);
  } finally {
    closeSync(fd);
  }
}

export function appendLedger(den: string, id: string, entry: LedgerEntry): void {
  mkdirSync(ledgerDir(den), { recursive: true });
  dropTornTail(ledgerFile(den, id));
  appendFileSync(ledgerFile(den, id), `${JSON.stringify(entry)}\n`);
}
