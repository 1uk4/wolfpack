// A task_graduate pick is the owner's approval. One registry of polls per api client, shared by the chat's session and the Needs you page.
import type { CardAnswers, PendingCard } from "@wolfpack/protocol";
import type { SdkClient } from "../../systems/thread/api";
import type { ThreadApi } from "../../systems/thread/api/types";

/** How long the poll keeps looking for the wolf's graduation requests: a queued answer, the wolf's turn, then one filing per pick. */
const APPROVE_DEADLINE_MS = 30 * 60_000;
/** Poll every 2 s for the first two minutes, then every 15 s. */
const APPROVE_FAST_MS = 120_000;
/** How long after the card the hub must have dated a request to count: two clocks, and one too close to tell stays in Needs you. */
const CLOCK_SKEW_MS = 5000;

export async function pollGraduations(
  work: SdkClient["work"],
  { ids, wolf, raisedAt, signal }: { ids: string[]; wolf: string; raisedAt: string; signal: AbortSignal | undefined },
  { now, sleep }: { now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void> },
): Promise<void> {
  const notBefore = Date.parse(raisedAt) + CLOCK_SKEW_MS;
  if (!work || Number.isNaN(notBefore)) return;
  const left = new Set(ids);
  // The wolf files each request when it reconciles the answer: look for them until the deadline.
  const started = now();
  const deadline = started + APPROVE_DEADLINE_MS;
  const opts = signal ? { signal } : undefined; // each call also has the client's own request timeout
  while (left.size && !signal?.aborted && now() < deadline) {
    try {
      const open = (await work.listRequests(undefined, opts)).requests.filter(
        (r) => r.status === "pending" && r.kind === "graduate" && r.requestedBy.wolf === wolf && left.has(r.workId!) && Date.parse(r.requestedAt) >= notBefore,
      );
      if (open.length && !signal?.aborted) {
        try {
          const { results } = await work.decideRequests({ body: { decisions: open.map((r) => ({ id: r.id, action: "approve" as const })) } }, opts);
          // The call succeeds even when some decisions fail: only the `ok` ones are done.
          const done = new Set(results.filter((x) => x.ok).map((x) => x.id));
          for (const r of open) if (done.has(r.id)) left.delete(r.workId!);
          if (done.size < open.length) console.warn("approveGraduations: the hub refused a graduation request; retrying");
        } catch {
          console.warn("approveGraduations: deciding the graduation requests failed; retrying");
        }
      }
    } catch {
      // a failed list is retried on the next pass
    }
    if (left.size && !signal?.aborted) await sleep(now() - started < APPROVE_FAST_MS ? 2000 : 15_000, signal);
  }
}

/** The graduation approvals still running per api client, by card: their picks and what stops the poller. */
const approvals = new WeakMap<ThreadApi, Map<string, { callId: string; wolf: string; raisedAt: string; ids: string[]; ctl: AbortController }>>();

export const hasApprovals = (api: ThreadApi): boolean => !!approvals.get(api)?.size;

function pickedIds(answers: CardAnswers): string[] {
  const value = (answers["picked"] as { value?: unknown } | undefined)?.value;
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

const offeredIds = (card: PendingCard["card"]): Set<string> => {
  const field = card.fields.find((f) => f.id === "picked");
  return new Set(field?.kind === "multi" ? field.options.map((o) => o.value) : []);
};

/** Called once the wolf has taken an answer (a skip: `{}`). The offered, picked items graduate; a later answer of the card replaces it. */
export function approvePicks(api: ThreadApi, threadId: string, pending: Pick<PendingCard, "callId" | "card" | "raisedAt">, answers: CardAnswers): void {
  const { card, callId, raisedAt } = pending;
  const wolf = card.meta?.["wolf"];
  if (card.tool !== "task_graduate" || typeof wolf !== "string" || !api.approveGraduations) return;
  let byCard = approvals.get(api);
  if (!byCard) approvals.set(api, (byCard = new Map()));
  const offered = offeredIds(card);
  const ids = pickedIds(answers).filter((id) => offered.has(id));
  const key = `${threadId}/${callId}`;
  if (byCard.get(key)?.ids.join() === ids.join()) return;
  cancelApproval(api, threadId, callId);
  if (!ids.length) return;
  const ctl = new AbortController();
  byCard.set(key, { callId, wolf, raisedAt, ids, ctl });
  void api
    .approveGraduations(ids, wolf, raisedAt, ctl.signal)
    .catch(() => console.warn("approveGraduations failed"))
    .finally(() => {
      if (byCard.get(key)?.ctl === ctl) byCard.delete(key);
    });
}

export function cancelSuperseded(api: ThreadApi, cards: readonly Pick<PendingCard, "callId" | "card" | "raisedAt">[]): void {
  const byCard = approvals.get(api);
  for (const [key, poll] of byCard ?? []) {
    const newer = cards.some(({ callId, card, raisedAt }) => {
      if (card.tool !== "task_graduate" || card.meta?.["wolf"] !== poll.wolf) return false;
      return callId !== poll.callId && Date.parse(raisedAt) > Date.parse(poll.raisedAt) && poll.ids.some((id) => offeredIds(card).has(id));
    });
    if (!newer) continue;
    poll.ctl.abort();
    byCard!.delete(key);
  }
}

export function cancelApproval(api: ThreadApi, threadId: string, callId: string): void {
  const byCard = approvals.get(api);
  const key = `${threadId}/${callId}`;
  byCard?.get(key)?.ctl.abort();
  byCard?.delete(key);
}
