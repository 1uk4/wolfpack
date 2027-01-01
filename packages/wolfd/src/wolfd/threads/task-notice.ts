/**
 * The task-update notice: the bound work item's volatile state (stage, its feature's child counts/stages, the working
 * document and the feature Record) is NOT in the system prompt, which stays byte-stable for prompt caching. Instead the
 * thread prepends ONE short line to the next user message that starts a turn ("Task update: stage in_build → shipped;
 * 2/3 tasks shipped; Record updated"). Several changes since the last notice coalesce into one line; nothing is sent
 * when nothing changed. The last-seen snapshot is kept per conversation on disk, so a restart does not repeat a notice.
 * Provider-agnostic: it is plain user text.
 */

/** A deliverable-role kind (a feature in the default shape), by role, not by name. */
const isDeliverable = (kind: string | undefined): boolean => roleOfWorkKind(kind ?? "") === "deliverable";
import { describeChange } from "@wolfpack/prompts";
import { createFocusStore } from "../adapters/focus-store.js";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pendingContextNotice } from "@wolfpack/engine/notices/context-notice.js";
import { memory } from "../adapters/memory.js";
import { hub as hubPort } from "../adapters/hub.js";
import { kb } from "../adapters/kb.js";
const { isCompleteStage, roleOfWorkKind } = kb();

interface TaskSnapshot {
  workId: string;
  stage: string;
  /** The feature's children: how many, how many shipped, and a fingerprint of every child's stage. */
  children?: { total: number; shipped: number; stages: string };
  /** Fingerprint of the item's working document and its feature's Record. */
  record: string;
}

export interface WorkItemLite {
  id: string;
  stage: string;
  kind?: string;
  domain?: string;
  partOf?: string | null;
  container?: boolean;
  /** The archived flag (F6-11). */
  archived?: boolean;
}

/** What the notice needs from the Work API (injectable for tests). */
export interface TaskNoticeReader {
  get(id: string): Promise<{ item: WorkItemLite; body: string } | undefined>;
  children(domain: string, featureId: string): Promise<WorkItemLite[]>;
}

export function workApiReader(work: { endpoint?: string; token?: string }): TaskNoticeReader {
  return {
    async get(id) {
      const r = await memory().fetchWorkItem(id, work);
      if (r.kind !== "ok") return undefined;
      return {
        item: {
          id,
          stage: r.item.stage ?? "",
          kind: r.item.kind,
          domain: r.item.domain,
          partOf: r.item.partOf,
          container: r.item.container,
          ...(r.item.archived ? { archived: true } : {}),
        },
        body: r.body,
      };
    },
    async children(domain, featureId) {
      const hub = hubPort().work(work, 3000);
      if (!hub) return [];
      const data = (await hub.work.list({ query: { workspace: domain, partOf: featureId, fields: "summary", archived: "1" } })) as { items?: WorkItemLite[] };
      return (data.items ?? []).filter((i) => typeof i.id === "string" && i.partOf === featureId);
    },
  };
}

const hash = (s: string): string => createHash("sha1").update(s).digest("hex").slice(0, 16);

const focusedItem = (den: string, conversationId: string): string | undefined => createFocusStore(den).ofConversation(Number(conversationId))?.itemId;
const statePath = (den: string, conversationId: string): string =>
  join(den, "factory", "task-notice", `${conversationId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * The bound item's current snapshot; undefined when unbound or a read the snapshot depends on failed (the baseline is kept,
 * nothing is said). A failed children read keeps the previous counts.
 */
async function takeSnapshot(den: string, conversationId: string, reader: TaskNoticeReader, prev?: TaskSnapshot): Promise<TaskSnapshot | undefined> {
  const workId = focusedItem(den, conversationId);
  if (!workId) return undefined;
  const got = await reader.get(workId);
  if (!got) return undefined;
  const { item, body } = got;
  const featureHint = isDeliverable(item.kind) ? item.id : (item.partOf ?? undefined);
  // The parent and the children are independent reads: run them together.
  const [parent, kids] = await Promise.all([
    !isDeliverable(item.kind) && item.partOf ? reader.get(item.partOf).catch(() => undefined) : Promise.resolve(undefined),
    featureHint && item.domain
      ? reader.children(item.domain, featureHint).then(
          (k) => k as WorkItemLite[] | undefined,
          () => undefined,
        )
      : Promise.resolve(undefined),
  ]);
  let featureId: string | undefined;
  let featureBody = "";
  if (isDeliverable(item.kind)) featureId = item.id;
  else if (item.partOf) {
    if (!parent) return undefined; // the parent could not be read: its Record is unknown, do not guess a change
    if (isDeliverable(parent.item.kind) && !parent.item.container) {
      featureId = parent.item.id;
      featureBody = parent.body;
    }
  }
  const snap: TaskSnapshot = { workId, stage: item.stage, record: hash(`${body}\u0000${featureBody}`) };
  if (featureId) {
    if (kids)
      snap.children = {
        total: kids.length,
        shipped: kids.filter((k) => isCompleteStage(k.stage)).length,
        stages: hash(
          kids
            .map((k) => `${k.id}:${k.stage}`)
            .sort()
            .join("\n"),
        ),
      };
    else if (prev?.workId === workId && prev.children) snap.children = prev.children;
  }
  return snap;
}

export interface PendingNotice {
  /** The line to prepend ("" when nothing changed). */
  text: string;
  /** Mark the snapshot as delivered; call after the message carrying the notice was accepted. */
  commit(): void;
}

/**
 * The notice due for this conversation. A first look, a bind/unbind/rebind (a different item: the system-prompt header
 * changes) or an unreadable Work API records the baseline without a notice.
 */
export async function pendingTaskNotice(den: string, conversationId: string, reader: TaskNoticeReader): Promise<PendingNotice> {
  const none: PendingNotice = { text: "", commit() {} };
  const path = statePath(den, conversationId);
  const prev = readJson<TaskSnapshot | null>(path) ?? undefined;
  let next: TaskSnapshot | undefined;
  try {
    next = await takeSnapshot(den, conversationId, reader, prev);
  } catch {
    return none;
  }
  const write = (s: TaskSnapshot | undefined) => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      if (!s) writeFileSync(path, "null");
      else {
        const tmp = `${path}.tmp`;
        writeFileSync(tmp, JSON.stringify(s));
        renameSync(tmp, path);
      }
    } catch {
      /* best effort: the worst case is one repeated notice */
    }
  };
  if (!next) {
    // Unbound (or unreadable binding file): forget the baseline so a later bind starts fresh. An unreadable API keeps it.
    if (prev && !focusedItem(den, conversationId)) write(undefined);
    return none;
  }
  if (!prev || prev.workId !== next.workId) {
    write(next);
    return none;
  }
  const text = describeChange(prev, next);
  if (!text) return none;
  return { text, commit: () => write(next) };
}

/**
 * Everything wolfd prepends to the next user message: the task update (needs the Work API) and the context update (a frozen
 * prompt section changed, context-notice.ts), as separate paragraphs in that order. One commit marks both delivered.
 * The context update is local (the sections re-render from files) and never waits on the Work API: only the task update
 * races the deadline, and a slow or failing Work API drops just that part.
 */
export async function pendingNotices(den: string, conversationId: string, reader?: TaskNoticeReader, deadlineMs = 1500): Promise<PendingNotice> {
  return memory().shareWorkReads(() => gatherNotices(den, conversationId, reader, deadlineMs));
}

async function gatherNotices(den: string, conversationId: string, reader: TaskNoticeReader | undefined, deadlineMs: number): Promise<PendingNotice> {
  const none: PendingNotice = { text: "", commit() {} };
  const context = await pendingContextNotice(den, conversationId).catch(() => none);
  let task = none;
  if (reader) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      task = await Promise.race([
        pendingTaskNotice(den, conversationId, reader).catch(() => none),
        new Promise<PendingNotice>((r) => {
          timer = setTimeout(() => r(none), deadlineMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    text: [task.text, context.text].filter(Boolean).join("\n\n"),
    commit() {
      task.commit();
      context.commit();
    },
  };
}

export { withTaskNotice, stripTaskNotice } from "@wolfpack/engine/notices/superseded-note.js";

/** Ask a host's taskNotice with a backstop timer (deadline + 500 ms) for a host that hangs; any failure means no notice. */
export async function fetchNotice(
  read: (conversationId: string, deadlineMs?: number) => Promise<PendingNotice>,
  conversationId: string,
  deadline: number,
): Promise<PendingNotice | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(conversationId, deadline),
      new Promise<undefined>((r) => {
        timer = setTimeout(() => r(undefined), deadline + 500);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
