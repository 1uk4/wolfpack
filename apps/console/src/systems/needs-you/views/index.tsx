"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CardAnswers, NeedsYouItem, PendingCard } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { approvePicks, cancelSuperseded } from "../../../shared/needs-you/approve-graduations";
import { ConfirmRow, GraduationRow, HandoffCardRow, rowCardKind, WolfMessageCardRow } from "../../../shared/needs-you/card-rows";
import { DEMO_OFFLINE, isDemoItem, needsYouDemo } from "../../../shared/needs-you/demo";
import { answerCode, answerRefusal } from "../../../shared/needs-you/refusal";
import { openTarget } from "../../../shared/needs-you/open-target";
import { CardRow, LoopRow, MessageRow, RequestRow, ToolCallRow, type RowState } from "../../../shared/needs-you/rows";
import { openRunInChat } from "../../../shared/chat-bar/run/run-open";
import { requestCard } from "../../../shared/chat-bar/run/wanted-card";
import { loadOf } from "../../../shared/query/hooks";
import { useClearLoop, useMessageDecision, useNeedsYouPages } from "../../../shared/query/needs-you-hooks";
import { QueryView } from "../../../shared/query/query-view";
import { explainWorkError, useApprovals, useDecideRequest, useDecideRequests } from "../../../shared/query/requests-hooks";
import type { ApprovalRow } from "../../../shared/sdk";
import { useFrameNeedsYou, useFramePresence, useFrameThreadApi, useFrameThreads } from "../../../shared/shell/frame-data";
import { noticeKey } from "../../../shared/shell/needs-you-model";
import { wolfHex } from "../../../shared/shell/sidebar-parts";
import { wolfLink } from "../../../shared/thread/thread-state";
import { useSystems } from "../../../shared/shell/systems-context";
import { toolAskIdOf } from "../../../shared/tool-ask/card-meta";
import { Button, ConfirmButton, StateBlock } from "../../../shared/ui/page";
import { useHeldRows } from "../model/held-rows";

const toolIdOf = (i: NeedsYouItem): string | null => (i.approvalKind === "tool_call" ? (i.requestId ?? null) : toolAskIdOf(i.card));
const batchable = (i: NeedsYouItem): boolean => !!i.requestId && i.kind !== "card" && !toolIdOf(i);
const DONE = { approve: "Approved", reject: "Rejected" } as const;
const AGE_TICK_MS = 30_000;

/** Everything waiting for the owner, oldest first, answered in the row. */
export function NeedsYouPage(): ReactNode {
  const first = useFrameNeedsYou();
  const [pages, setPages] = useState(1);
  const more = useNeedsYouPages(pages > 1 ? pages : null);
  // What was shown stays while a further page loads.
  const shown = useRef<ReturnType<typeof useFrameNeedsYou>["load"] | null>(null);
  const moreLoad = loadOf(more, pages === 1);
  const load = pages === 1 ? first.load : moreLoad.status === "ready" ? moreLoad : (shown.current ?? first.load);
  shown.current = load.status === "ready" ? load : null;

  const demo = needsYouDemo();
  const data = load.status === "ready" ? load.data : null;
  const held = useHeldRows(data ? [...data.items, ...demo.items] : null);

  const requests = useApprovals();
  // Every request seen stays, so an answered row keeps its wolf, target and text after the request has left the list.
  const byId = useRef(new Map<string, ApprovalRow>()).current;
  for (const r of [...(requests.data ?? []), ...demo.requests]) byId.set(r.id, r);
  const threads = useFrameThreads().load;
  const presence = useFramePresence().load;
  const wolfColor = (wolf: string) => wolfHex(presence.status === "ready" ? presence.data.find((w) => w.name === wolf)?.color : undefined);
  const { systems } = useSystems();
  const isAway = (name: string | undefined): boolean => {
    if (name === DEMO_OFFLINE) return true;
    if (!name || !data?.stale.includes(name) || presence.status !== "ready") return false;
    const w = presence.data.find((x) => x.name === name);
    return w !== undefined && wolfLink(w, Date.now()) === "offline";
  };
  const workLink = systems.find((s) => s.id === "work")?.links["item"] as ((id: string) => string) | undefined;
  const itemLink = workLink ?? ((id: string) => `#/work?id=${id}`);

  const writes = useWritesEnabled();
  const one = useDecideRequest();
  const many = useDecideRequests();
  const clear = useClearLoop();
  const [states, setStates] = useState<ReadonlyMap<string, RowState>>(new Map());
  const set = (items: readonly NeedsYouItem[], state: (i: NeedsYouItem) => RowState) =>
    setStates((m) => new Map([...m, ...items.map((i) => [noticeKey(i), state(i)] as const)]));

  const decide = async (item: NeedsYouItem, decision: "approve" | "reject") => {
    if (isDemoItem(item)) return set([item], () => ({ outcome: DONE[decision] }));
    set([item], () => ({ busy: decision }));
    const r = await one.run({ rid: item.requestId!, decision });
    set([item], () => (r.ok ? { outcome: DONE[decision] } : { error: explainWorkError(r.error) }));
  };
  const clearLoop = async (item: NeedsYouItem) => {
    if (isDemoItem(item)) return set([item], () => ({ outcome: "Cleared" }));
    set([item], () => ({ busy: "clear" }));
    const r = await clear.run({ workId: item.workId! });
    set([item], () => (r.ok ? { outcome: "Cleared" } : { error: explainWorkError(r.error) }));
  };

  const threadApi = useFrameThreadApi();
  useEffect(() => {
    if (!threadApi || !data) return;
    cancelSuperseded(
      threadApi,
      data.items.flatMap((i) =>
        i.kind === "card" && i.card && i.callId ? [{ callId: i.callId, raisedAt: i.raisedAt, card: i.card as PendingCard["card"] }] : [],
      ),
    );
  }, [threadApi, data]);
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), AGE_TICK_MS);
    return () => clearInterval(t);
  }, []);
  const message = useMessageDecision();
  /** What a hand-off row says once the hub drops it, by what was pressed. */
  const handedOff = useRef(new Map<string, string>()).current;
  const answerCard = async (item: NeedsYouItem, answers: CardAnswers, busy: "approve" | "reject", done: string) => {
    if (isDemoItem(item)) return set([item], () => ({ outcome: done }));
    set([item], () => ({ busy }));
    try {
      await threadApi.answerCard(item.threadId!, item.callId!, answers);
      set([item], () => ({ outcome: done }));
      approvePicks(threadApi, item.threadId!, { callId: item.callId!, card: item.card as PendingCard["card"], raisedAt: item.raisedAt }, answers);
    } catch (e) {
      const gone = answerCode(e) === "not_found" || answerCode(e) === "conflict";
      set([item], () => (gone ? { outcome: "Already answered" } : { error: answerRefusal(e, "Could not answer. Try again.") }));
    } finally {
      void first.reload();
    }
  };
  const handOff = async (item: NeedsYouItem, yes: boolean) => {
    const key = noticeKey(item);
    try {
      if (!isDemoItem(item)) await threadApi.answerCard(item.threadId!, item.callId!, { confirm: { value: yes } });
      handedOff.set(key, yes ? "Handed off" : "Declined");
      if (!yes || isDemoItem(item)) set([item], () => ({ outcome: handedOff.get(key)! }));
    } catch (e) {
      if (answerCode(e) === "not_found") set([item], () => ({ outcome: "Already answered" }));
      throw e;
    } finally {
      void first.reload();
    }
  };

  /** A row the hub has dropped offers no buttons. */
  const stateOf = (i: NeedsYouItem): RowState => {
    const key = noticeKey(i);
    const s = states.get(key) ?? {};
    // A hand-off says for itself that its answer is held.
    if (i.heldAnswer && rowCardKind(i) !== "handoff") return { outcome: "Answered; waiting for your other answers" };
    return held.gone.has(key) && !s.outcome && !s.busy ? { outcome: handedOff.get(key) ?? s.error ?? "No longer waiting" } : s;
  };

  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selectable = held.rows.filter((i) => {
    const s = stateOf(i);
    return batchable(i) && !s.busy && !s.outcome && (i.approvalKind !== "message" || byId.has(i.requestId!));
  });
  const chosen = selectable.filter((i) => picked.has(noticeKey(i)));
  const all = selectable.length > 0 && chosen.length === selectable.length;
  const decideMany = async (action: "approve" | "reject") => {
    const real = chosen.filter((i) => !isDemoItem(i));
    set(chosen, (i) => (isDemoItem(i) ? { outcome: DONE[action] } : { busy: action }));
    const unpick = (done: readonly NeedsYouItem[]) => setPicked((p) => new Set([...p].filter((k) => !done.some((i) => noticeKey(i) === k))));
    unpick(chosen.filter(isDemoItem));
    if (real.length === 0) return;
    const r = await many.run({ decisions: real.map((i) => ({ id: i.requestId!, action })) });
    set(real, (i) => {
      if (!r.ok) return { error: explainWorkError(r.error) };
      const res = r.data.results.find((x) => x.id === i.requestId);
      return res?.ok ? { outcome: DONE[action] } : { error: res?.error.message ?? "Not decided." };
    });
    if (r.ok) unpick(real.filter((i) => r.data.results.some((x) => x.id === i.requestId && x.ok)));
  };

  const eachToolCallOnce = held.rows.filter((i, n, every) => !toolIdOf(i) || every.findIndex((x) => toolIdOf(x) === toolIdOf(i)) === n);
  const row = (item: NeedsYouItem): ReactNode => {
    const key = noticeKey(item);
    const askId = toolIdOf(item);
    const away = isAway(item.wolf ?? byId.get(item.requestId ?? "")?.requestedBy.wolf);
    if (askId) return <ToolCallRow key={key} askId={askId} away={away} />;
    const open = openTarget(item, threads.status === "ready" ? threads.data : [], itemLink);
    const common = {
      item,
      open,
      state: stateOf(item),
      off: !writes,
      away,
      onOpen: item.kind === "loop" && open?.threadId ? () => openRunInChat(open.threadId!) : undefined,
    };
    const card = { ...common, off: !writes && !isDemoItem(item) };
    switch (rowCardKind(item)) {
      case "handoff":
        return <HandoffCardRow key={key} {...card} send={(yes) => handOff(item, yes)} reload={first.reload} />;
      case "message":
        return (
          <WolfMessageCardRow
            key={key}
            {...card}
            send={(id, action) => (isDemoItem(item) ? Promise.resolve({ message: { status: action === "send" ? "sent" : "declined" } }) : message(id, action))}
          />
        );
      case "graduation":
        return <GraduationRow key={key} {...card} onApprove={(ids) => void answerCard(item, { picked: { value: ids } }, "approve", "Approved")} />;
      case "confirm":
        return (
          <ConfirmRow
            key={key}
            {...card}
            onAnswer={(yes, label) => void answerCard(item, { confirm: { value: yes } }, yes ? "approve" : "reject", `Answered: ${label}`)}
          />
        );
    }
    if (item.kind === "card") {
      const { callId, wolf } = item;
      const thread = open?.threadId;
      const answer = wolf && callId && (thread || away) && !common.state.outcome ? () => void (thread && requestCard(wolf, thread, callId)) : undefined;
      return <CardRow key={key} {...common} onAnswer={answer} />;
    }
    if (item.kind === "loop") return <LoopRow key={key} {...common} onClear={() => void clearLoop(item)} />;
    const answer = {
      ...common,
      off: common.off || !item.requestId,
      request: item.requestId ? byId.get(item.requestId) : undefined,
      wolfColor,
      picked: picked.has(key),
      onPick: () =>
        setPicked((p) => {
          const n = new Set(p);
          if (!n.delete(key)) n.add(key);
          return n;
        }),
      onDecide: (d: "approve" | "reject") => void decide(item, d),
    };
    if (item.approvalKind === "message") return <MessageRow key={key} {...answer} />;
    return <RequestRow key={key} {...answer} itemHref={item.workId ? itemLink(item.workId) : undefined} />;
  };

  const requestsLoad = loadOf(requests);
  const canSelect = held.rows.some(batchable);
  return (
    <section data-testid="needs-you-page" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <QueryView load={load} loadingText="Loading what waits for you…" onRetry={() => void first.reload()}>
        {() => (
          <div {...held.props}>
            {held.rows.length > 0 ? (
              <div
                data-testid="needs-you-select"
                inert={!canSelect}
                className={`flex min-h-11 flex-wrap items-center gap-2 px-4 pt-2 ${canSelect ? "" : "invisible"}`}
              >
                <label className="inline-flex min-h-11 items-center gap-2 pr-2 text-sm">
                  <span className="inline-flex size-11 items-center justify-center">
                    <input
                      type="checkbox"
                      className="size-5 accent-current"
                      checked={all}
                      disabled={!writes || selectable.length === 0}
                      onChange={() => setPicked(all ? new Set() : new Set(selectable.map(noticeKey)))}
                    />
                  </span>
                  {data?.next ? "Select shown" : "Select all"}
                </label>
                {chosen.length > 0 ? (
                  <>
                    <Button disabled={!writes || many.busy} onClick={() => void decideMany("approve")}>
                      Approve {chosen.length}
                    </Button>
                    <ConfirmButton label={`Reject ${chosen.length}`} disabled={!writes || many.busy} onConfirm={() => void decideMany("reject")} />
                  </>
                ) : null}
              </div>
            ) : null}
            {held.rows.length === 0 ? (
              <StateBlock kind="empty" text="Nothing is waiting for you." />
            ) : (
              <ul aria-label="Needs you" className="flex flex-col divide-y divide-border/40">
                {eachToolCallOnce.map(row)}
              </ul>
            )}
            {requestsLoad.status === "error" ? <StateBlock kind="error" text={requestsLoad.message} onRetry={() => void requests.refresh()} /> : null}
          </div>
        )}
      </QueryView>
      {moreLoad.status === "error" ? <StateBlock kind="error" text={moreLoad.message} onRetry={() => void more.refresh()} /> : null}
      {data?.next ? (
        <div className="p-4">
          <Button busy={more.isFetching} onClick={() => setPages((n) => n + 1)}>
            Load more
          </Button>
        </div>
      ) : null}
    </section>
  );
}
