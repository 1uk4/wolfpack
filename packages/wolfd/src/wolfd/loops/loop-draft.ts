/**
 * Drafting a loop (work-wolfpack-z13FpiK): one short helper model call on the wolf's MAIN tier model that turns the owner's description
 * into a loop's title, `## Prompt` text and settings. It mirrors focus/classifier-model.ts (createEngine + engine.call) and touches no
 * thread, conversation, focus or work item: the answer is a suggestion the hub hands back to the owner.
 */
import { Cron } from "croner";
import { createEngine, type Engine, type ModelTable } from "@wolfpack/engine";
import { LoopDraftResponseSchema, LOOP_DRAFT_MAX_MINUTES, type LoopDraftBody, type LoopDraftResponse } from "@wolfpack/protocol";
import { z } from "zod";

const DRAFT_TIMEOUT_MS = 60_000;
const DRAFT_MAX_TOKENS = 2_000;
/** LoopSchema has no cap on dropAfterMinutes; a week is the longest a drafted run may wait. */
const DROP_AFTER_MAX_MINUTES = 7 * 24 * 60;

export type DraftRequest = Pick<LoopDraftBody, "domain" | "description" | "current"> & {
  /** The pack time zone (IANA) the cron is read in; absent: the wolf's own zone. */
  timezone?: string | undefined;
};
export type DraftCall = (o: { system: string; prompt: string; signal: AbortSignal }) => Promise<unknown>;

const SYSTEM = `You help the owner set up a "loop": a work item whose prompt a wolf runs on a cron schedule, unattended, in its own thread.
Answer with ONE JSON object and nothing else (no code fences, no commentary):
{"title": string, "prompt": string, "repeat": string, "whenBusy": "parallel"|"wait", "ifOffline": "skip"|"retry", "durationMinutes": integer, "dropAfterMinutes"?: integer}
Rules:
- title: short, plain, under 80 characters.
- prompt: the text under the item's "## Prompt" heading. It is written for the wolf itself to run unattended: second person, self-contained, says what to read, what to do and what to report. It cannot ask the owner questions mid-run; anything needing the owner goes on a "NEEDS-YOU:" line at the end of the reply.
- repeat: a standard 5-field cron expression (minute hour day-of-month month day-of-week). Never 6 fields, never seconds. The time zone is given in the request.
- whenBusy: "wait" = if the wolf is busy at the due time, wait until idle; "parallel" = start the run alongside the busy turn. Default "wait".
- ifOffline: "skip" = if the wolf is offline at the due time, skip that run; "retry" = keep trying until dropAfterMinutes. Default "skip".
- durationMinutes: the time cap for one run, an integer from 1 to ${LOOP_DRAFT_MAX_MINUTES}.
- dropAfterMinutes: optional; how long a waiting or retrying run may wait before it is dropped.`;

function promptFor(req: DraftRequest, error?: string): string {
  return [
    `Domain: ${req.domain}`,
    `Time zone: the cron in "repeat" is read in ${req.timezone ?? "the owner's local time zone"}.`,
    `The owner's description:\n${req.description}`,
    ...(req.current ? [`Current values (the owner is redrafting; keep what still fits):\n${JSON.stringify(req.current)}`] : []),
    ...(error ? [`Your previous answer was rejected: ${error}\nAnswer again with a corrected JSON object only.`] : []),
  ].join("\n\n");
}

const unfence = (text: string): string =>
  text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

const Raw = z.object({
  title: z.string(),
  prompt: z.string(),
  repeat: z.string(),
  whenBusy: z.enum(["parallel", "wait"]).optional(),
  ifOffline: z.enum(["skip", "retry"]).optional(),
  durationMinutes: z.number().optional(),
  dropAfterMinutes: z.number().optional(),
});

/** Parses and checks one reply; throws with the reason (fed back to the model on the retry). */
function check(reply: unknown): LoopDraftResponse {
  const obj = typeof reply === "string" ? JSON.parse(unfence(reply)) : reply;
  const raw = Raw.parse(obj);
  const fields = raw.repeat.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`repeat must be a standard 5-field cron expression, got ${JSON.stringify(raw.repeat)}`);
  try {
    new Cron(fields.join(" "), { paused: true });
  } catch (e) {
    throw new Error(`repeat is not a valid cron expression (${JSON.stringify(raw.repeat)}): ${(e as Error).message}`);
  }
  const minutes = Math.min(LOOP_DRAFT_MAX_MINUTES, Math.max(1, Math.round(raw.durationMinutes ?? 30)));
  return LoopDraftResponseSchema.parse({
    title: raw.title.trim().slice(0, 200),
    prompt: raw.prompt.trim(),
    repeat: fields.join(" "),
    whenBusy: raw.whenBusy ?? "wait",
    ifOffline: raw.ifOffline ?? "skip",
    durationMinutes: minutes,
    ...(raw.dropAfterMinutes && raw.dropAfterMinutes >= 1 ? { dropAfterMinutes: Math.min(DROP_AFTER_MAX_MINUTES, Math.round(raw.dropAfterMinutes)) } : {}),
  });
}

/** Asks for a draft; one retry with the error text, then throws "draft failed". The retry shares the one 60s budget (timeoutMs covers both attempts). */
export async function draftLoop(call: DraftCall, req: DraftRequest, opts: { timeoutMs?: number } = {}): Promise<LoopDraftResponse> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? DRAFT_TIMEOUT_MS);
  let error: string | undefined;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return check(await call({ system: SYSTEM, prompt: promptFor(req, error), signal: ctl.signal }));
      } catch (e) {
        if (ctl.signal.aborted) throw new Error("draft failed: the wolf took too long");
        error = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".") || "reply"}: ${i.message}`).join("; ") : (e as Error).message;
      }
    }
    throw new Error(`draft failed: ${error}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The wolf's drafter: an engine on the MAIN tier's model and provider, resolved once. Throws "no main-tier model configured" when there is none. */
export function buildLoopDrafter(table: ModelTable, opts: { apiKey?: string; timeoutMs?: number } = {}): (req: DraftRequest) => Promise<LoopDraftResponse> {
  let engine: Engine | undefined;
  // Built on the first draft, like classifier-model.ts, and memoised. An unusable tier or provider fails that draft ("draft failed: <reason>"), never wolfd's startup.
  const engineFor = (): Engine => {
    if (engine) return engine;
    const main = table.tiers.main;
    if (!main?.model) throw new Error("no main-tier model configured");
    const model = main.model;
    engine = createEngine({
      provider: main.provider,
      ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
      defaultModel: model,
      // Reuses the `classify` step name: its usage is logged under the observe step until a dedicated loopDraft step exists (follow-up).
      steps: { classify: { model, maxTokens: DRAFT_MAX_TOKENS } },
      requestTimeoutMs: opts.timeoutMs ?? DRAFT_TIMEOUT_MS,
    });
    return engine;
  };
  return (req) =>
    draftLoop(
      (o) => engineFor().call("classify", z.unknown(), { system: o.system, prompt: o.prompt, signal: o.signal, maxRetries: 0 }),
      req,
      opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {},
    );
}
