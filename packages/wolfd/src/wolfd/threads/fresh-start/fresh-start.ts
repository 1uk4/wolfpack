/** The wolf's side of a fresh start. */
import { rmSync } from "node:fs";
import type { FreshStartBody, PendingCard } from "@wolfpack/protocol";
import { forgetContext } from "@wolfpack/engine/notices/context-notice.js";
import { FRESH_START_COMPACTING, FRESH_START_WORKING, FreshStartRefused } from "@wolfpack/engine/turn";
import { freshStartPrompt } from "@wolfpack/prompts";
import { HttpError } from "../../http-error.js";
import type { WolfdContext } from "../../wolfd-context.js";
import type { ThreadRuntime } from "../thread.js";
import { addNotes, clearSides, hasNotes, notesPath, sideNotesPath } from "./notes.js";

const OPEN_CARD = "Answer or skip the open question first.";
const NOTES_NOT_SAVED = "The notes on finished subjects couldn't be saved, so nothing was cleared. Try again.";
const PRESS_ID = /^fresh-([A-Za-z0-9-]{1,64})$/;

/** Every not-closed helper under the home thread, dormant ones (no thread loaded yet) included. */
function helperLines(svc: WolfdContext, homeId: string): string[] {
  const all = svc.threads.summaries();
  const cards = svc.pendingCards() as PendingCard[];
  const under = new Set([homeId]);
  // A child can be listed before its parent: repeat until nothing is added.
  for (let size = 0; size !== under.size;) {
    size = under.size;
    for (const s of all) if (s.parentThreadId && under.has(s.parentThreadId)) under.add(s.id);
  }
  return all
    .filter((s) => s.id !== homeId && under.has(s.id) && !("closed" in s && s.closed))
    .map((s) => {
      const question = cards.filter((c) => c.threadId === s.id).flatMap((c) => c.card.fields.map((f) => f.label));
      return `- ${s.title} (${s.id})${question.length ? `, waiting on the question: ${question.join(" / ")}` : ""}`;
    });
}

export async function askForPage(svc: WolfdContext, home: ThreadRuntime, pressId: string): Promise<void> {
  const requestId = `fresh-page:${pressId}`;
  if (await home.hasRequest(requestId)) return;
  if (home.cards.pendingAll().length > 0) throw new HttpError("busy", OPEN_CARD);
  if (home.status() === "busy") throw new HttpError("busy", FRESH_START_WORKING);
  if ((await home.contextStats()).compacting) throw new HttpError("busy", FRESH_START_COMPACTING);
  const den = svc.opts.den;
  if (!den) throw new HttpError("memory_unavailable", "this wolf has no den to keep notes in");
  const date = new Date().toLocaleDateString("en-CA");
  const text = freshStartPrompt(pressId, sideNotesPath(den, home.summary.id, pressId), date);
  // internal: a task notice would be used up on a turn whose context is about to go, and Stop must not send the request again.
  await home.submit(text, "reject", [], { origin: "system", internal: true, typed: [], requestId });
  // Only once accepted: a refused press must leave the notes of the page already written.
  try {
    clearSides(den, home.summary.id, pressId);
  } catch (e) {
    svc.opts.onError?.(e);
  }
}

export async function freshStartThread(svc: WolfdContext, home: ThreadRuntime, body: FreshStartBody): Promise<void> {
  const den = svc.opts.den;
  const id = home.summary.id;
  // Part of a file name, so anything else skips the notes.
  const pressId = PRESS_ID.exec(body.requestId)?.[1];
  const withNotes = (page: string): string => {
    if (!den) return page;
    try {
      // Inside the commit: a refused clear never touches the notes.
      if (pressId) addNotes(den, id, pressId);
      return hasNotes(den, id) ? `${page}\n\nNotes on finished subjects: ${notesPath(den, id)}` : page;
    } catch (e) {
      svc.opts.onError?.(e);
      throw new HttpError("engine_error", NOTES_NOT_SAVED);
    }
  };
  try {
    await home.conv.freshStart({
      requestId: body.requestId,
      blocked: (toolResult) => {
        if (home.cards.pendingAll().length > 0 || (toolResult !== undefined && !home.seenEntries.has(toolResult as never))) return OPEN_CARD;
        // An answer on its way in (or a turn not yet seen to end) is work too.
        return home.status() === "busy" ? FRESH_START_WORKING : undefined;
      },
      dropSession: async () => svc.opts.releaseSession?.(home.conv),
      page: () => {
        const helpers = helperLines(svc, id);
        return withNotes(helpers.length ? `${body.handoff}\n\nHelpers of this thread:\n${helpers.join("\n")}` : body.handoff);
      },
    });
  } catch (e) {
    if (e instanceof FreshStartRefused) throw new HttpError(e.reason === "memory" ? "memory_unavailable" : "busy", e.message);
    throw e;
  }
  if (!den) return;
  forgetContext(den, home.conv.id);
  try {
    // Only this press's: a late repeat must not remove what a newer press has written.
    if (pressId) rmSync(sideNotesPath(den, id, pressId), { force: true });
  } catch (e) {
    svc.opts.onError?.(e);
  }
}
