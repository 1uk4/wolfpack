/**
 * Read side of a conversation for extensions: what kind of conversation this is (root, fork, task-owned) and the
 * messages it appended itself, in order. pi-durable's `afterResponse` HookApi exposes neither the conversation record
 * nor its history, so the engine registers a reader over the opened Harness, keyed by the wolf's den, and the
 * durable adapter hands the bound form to hooks as `HookContext.conversation`.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CompactionEntry, ResetEntry, type Conversation, type Harness } from "@earendil-works/pi-durable";
import type { Card, CardAnswers } from "@wolfpack/protocol";
import type { CardLookup, ConversationClass, ConversationMessage, EngineReadyInfo } from "../extension/index.js";
import { CUT_NOTE_KIND, STOP_FINAL_KIND } from "../tools/interrupt.js";
import { CARD_ANSWER_KIND, USER_ENTRY_KIND, cardOfToolMessage, type CardAnswerData } from "./cards.js";

const ctx = BACKGROUND_CONTEXT;
const PAGE = 200;
/** How far back a card lookup reads (pages): a card older than this counts as never raised, so the caller re-asks. */
const CARD_SCAN_PAGES = 20;
const FRESH_START_REQUEST = /\[fresh-start id=[A-Za-z0-9-]+\]"/;

export interface ConversationReader {
  /** Classify by the immutable ConversationRecord. `undefined` for an unknown id. Cached: records never change. */
  classify(conversationId: number): Promise<ConversationClass | undefined>;
  /**
   * Messages (user, assistant, tool results) this conversation appended itself with entry id > `afterEntryId`, oldest
   * first. A fork's inherited history is excluded, so a fork reads only what happened after the fork point.
   */
  messagesSince(conversationId: number, afterEntryId?: number): Promise<ConversationMessage[]>;
  /** Every message visible to the conversation, inherited fork history included, oldest first. */
  messagesInHistory(conversationId: number): Promise<ConversationMessage[]>;
  /**
   * The newest card raised by `tool` for which `matches(card)` holds, read from the structured entries (the card in the
   * tool result's details, the answer entry keyed by its call id) and scanned newest-first, so it stops at the hit.
   */
  latestCard(conversationId: number, tool: string | string[], matches: (card: Card, tool: string) => boolean): Promise<CardLookup | undefined>;
  /** The host owns the interval consolidation timer (wolfd); extensions must not start another. */
  hostConsolidationTimer?: boolean;
  /** Run `fn` when the engine closes. */
  onClose(fn: () => void): void;
  /** Called by the engine on close. */
  close(): void;
}

export function createConversationReader(harness: Harness): ConversationReader {
  const classes = new Map<number, ConversationClass>();
  const closers = new Set<() => void>();

  async function classify(id: number): Promise<ConversationClass | undefined> {
    const hit = classes.get(id);
    if (hit) return hit;
    const record = await harness.commit((tx) => tx.conversation(id as never), ctx);
    if (!record) return undefined;
    let cls: ConversationClass;
    if (record.owner) {
      cls = { kind: "task", taskId: Number(record.owner.taskId), ownerConversationId: Number(record.owner.conversationId) };
    } else if (record.parent) {
      const parent = await classify(Number(record.parent.conversationId));
      // A fork of a task-owned conversation is a branch of a subagent's work: it stays task (quiet, no capture,
      // no binding). Any other fork resolves to the root of its lineage.
      const lineageRoot = parent?.kind === "fork" ? parent.lineageRoot : Number(record.parent.conversationId);
      cls =
        parent?.kind === "task"
          ? parent
          : { kind: "fork", parentConversationId: Number(record.parent.conversationId), forkedAt: Number(record.parent.at), lineageRoot };
    } else {
      cls = { kind: "root" };
    }
    classes.set(id, cls);
    return cls;
  }

  async function readMessages(id: number, afterEntryId: number, inherited: boolean): Promise<ConversationMessage[]> {
    const conv: Conversation | undefined = await harness.conversation(id as never, ctx);
    if (!conv) return [];
    const out: ConversationMessage[] = [];
    let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
    do {
      const page = await conv.entries({ order: "ascending", minEntryId: (afterEntryId + 1) as never }, PAGE, cursor, ctx);
      for (const entry of page.items) {
        // entries() is fork-aware: skip what the parent appended and this conversation inherited.
        if (!inherited && Number(entry.conversationId) !== id) continue;
        // A compaction summary restates messages the observer already saw (or flushed just before it): not new talk.
        if (CompactionEntry.is(entry)) continue;
        // A fresh start's page and the request for it are not the owner's words.
        if (ResetEntry.is(entry) || (entry.kind === USER_ENTRY_KIND && FRESH_START_REQUEST.test(JSON.stringify(entry.model)))) continue;
        // Interrupt notes are instructions to the model, not what the owner said.
        if (entry.kind === CUT_NOTE_KIND || entry.kind === STOP_FINAL_KIND) continue;
        for (const message of entry.model ?? []) out.push({ entryId: Number(entry.id), message });
      }
      cursor = page.next;
    } while (cursor);
    return out;
  }

  async function latestCard(id: number, tool: string | string[], matches: (card: Card, tool: string) => boolean): Promise<CardLookup | undefined> {
    const tools = [tool].flat();
    const conv: Conversation | undefined = await harness.conversation(id as never, ctx);
    if (!conv) return undefined;
    // Newest first: what is seen before the card is what happened after it.
    const answers = new Map<string, CardAnswers>();
    const skipped = new Set<string>();
    const later: ConversationMessage[] = [];
    let userSince = false;
    let inputSince = false;
    const superseded = new Set<string>();
    let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
    for (let pages = 0; pages < CARD_SCAN_PAGES; pages++) {
      const page = await conv.entries({ order: "descending" }, PAGE, cursor, ctx);
      for (const entry of page.items) {
        if (Number(entry.conversationId) !== id) continue;
        const kind = (entry as { kind?: string }).kind;
        if (kind === CARD_ANSWER_KIND) {
          for (const c of ((entry as { data?: unknown }).data as CardAnswerData | undefined)?.cards ?? []) {
            if (c.skipped) skipped.add(c.callId);
            else answers.set(c.callId, c.answers);
            if (inputSince) superseded.add(c.callId);
          }
          inputSince = true;
          continue;
        }
        if (kind === USER_ENTRY_KIND) {
          userSince = true;
          inputSince = true;
          continue;
        }
        for (const message of entry.model ?? []) {
          const m = message as { role?: string; toolName?: string; toolCallId?: string };
          if (m.role !== "toolResult" || !tools.includes(m.toolName!)) continue;
          const card = cardOfToolMessage(message);
          if (!card || !m.toolCallId || !matches(card, m.toolName!)) {
            later.push({ entryId: Number(entry.id), message });
            continue;
          }
          const answered = answers.get(m.toolCallId);
          return {
            callId: m.toolCallId,
            card,
            status: answered ? "answered" : skipped.has(m.toolCallId) ? "skipped" : userSince ? "dismissed" : "pending",
            ...(answered ? { answers: answered } : {}),
            ...(superseded.has(m.toolCallId) ? { answerSuperseded: true } : {}),
            laterResults: later,
          };
        }
      }
      if (!page.next) break;
      cursor = page.next;
    }
    return undefined;
  }

  return {
    classify,
    messagesSince: (id, after = 0) => readMessages(id, after, false),
    messagesInHistory: (id) => readMessages(id, 0, true),
    latestCard,
    onClose: (fn) => void closers.add(fn),
    close: () => {
      for (const fn of closers) {
        try {
          fn();
        } catch {
          /* best effort */
        }
      }
      closers.clear();
    },
  };
}

// ─── Registry (per den) ────────────────────────────────────────────────────

const readers = new Map<string, ConversationReader>();

const pendingClosers = new Map<string, Array<() => void>>();

/**
 * Run `fn` when the engine on this den closes. Usable before the engine exists (extensions are built first): the hook
 * is queued and handed to the reader when it is attached, so cleanup does not depend on a conversation ever running.
 */
export function onEngineCloseFor(den: string, fn: () => void): void {
  const reader = readers.get(den);
  if (reader) return reader.onClose(fn);
  pendingClosers.set(den, [...(pendingClosers.get(den) ?? []), fn]);
}

export type { EngineReadyInfo };
const pendingReady = new Map<string, Array<(info: EngineReadyInfo) => void>>();

/**
 * Run `fn` once when the engine on this den is attached (immediately if it already is). The boot-time hook for
 * extensions under durable hosts, which have no `lifecycle.start`.
 */
export function onEngineReadyFor(den: string, fn: (info: EngineReadyInfo) => void): () => void {
  const reader = readers.get(den);
  if (reader) {
    runReady(reader, fn);
    return () => {};
  }
  pendingReady.set(den, [...(pendingReady.get(den) ?? []), fn]);
  // Cancel: drop this entry if the engine has not attached yet (no leak for an instance that is stopped first).
  return () => {
    const rest = (pendingReady.get(den) ?? []).filter((f) => f !== fn);
    if (rest.length) pendingReady.set(den, rest);
    else pendingReady.delete(den);
  };
}

function runReady(reader: ConversationReader, fn: (info: EngineReadyInfo) => void): void {
  try {
    fn({ hostConsolidationTimer: reader.hostConsolidationTimer === true, onEngineClose: (f) => reader.onClose(f) });
  } catch (err) {
    console.error("[engine] onEngineReady failed:", err instanceof Error ? err.message : err);
  }
}

/** One engine per den: registering a second reader for the same den replaces the first (and warns). */
export function registerConversationReader(den: string, reader: ConversationReader): () => void {
  if (readers.has(den)) console.warn(`[engine] conversation reader for ${den} replaced: two engines open on one den`);
  readers.set(den, reader);
  for (const fn of pendingClosers.get(den) ?? []) reader.onClose(fn);
  pendingClosers.delete(den);
  const ready = pendingReady.get(den) ?? [];
  pendingReady.delete(den);
  for (const fn of ready) runReady(reader, fn);
  return () => {
    if (readers.get(den) === reader) readers.delete(den);
  };
}

/**
 * Create + register the reader for an opened Harness. every host that opens a Harness (openWolfEngine, wolfd) must call this so
 * hooks always get `HookContext.conversation`; the returned detach clears closers and unregisters.
 * `hostConsolidationTimer`: the host runs its own interval consolidation, so the extension must not start one.
 */
export function attachConversationReader(harness: Harness, den: string, opts: { hostConsolidationTimer?: boolean } = {}): () => void {
  const reader = createConversationReader(harness);
  reader.hostConsolidationTimer = opts.hostConsolidationTimer === true;
  const unregister = registerConversationReader(den, reader);
  return () => {
    reader.close();
    unregister();
  };
}

export function conversationReaderFor(den: string): ConversationReader | undefined {
  return readers.get(den);
}
