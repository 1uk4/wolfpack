"use client";
// The paged ask sheet (TH-11, TH-14.91): one page at a time, Next saves the page as a draft, Submit sends the page on screen with the note.
// Data goes through the thread hooks only (useSaveCardPage, useCardNote, useSubmitCard). Images in an answer box bind with that answer.
import { approvePicks } from "../../../../shared/needs-you/approve-graduations";
import { wantedAnswered, wantedRefused } from "../../../../shared/chat-bar/run/wanted-card";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Loader2Icon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { PendingCard } from "@wolfpack/protocol";
import { cn } from "../../../../shared/ui/cn";
import { MessageResponse } from "../../../../shared/ui/message";
import { escapeRawHtml } from "../../../../shared/ui/markdown/escape-html";
import { useRuntime } from "../../../../shared/app/app";
import { DEMO_CALL_ID } from "../../../../shared/chat-bar/ask-demo";
import { useDraftPort, useThreadApi, useBindCardText, useCardNote, useSkipCard, useSaveCardPage, useSubmitCard } from "../../hooks";
import { actionLabel, missingHint, missingNames, progressPercent, stepsKeyOf } from "../../model/ask-flow";
import { clampPage } from "../../model/ask-dock";
import { applyTyped, multiParts, pruneLocal, reconcile, replyLabel } from "../../model/ask-fields";
import { imagesOf, withImages } from "../../model/ask-images";
import { createAttachments, fetchedBlob, localBlob, type Attachments } from "../../model/attachments";
import { sessionEntry } from "../../model/session-registry";
import { AskControl } from "./ask-control";
import { AskDockSlot } from "./ask-dock-slot";
import { draftAnswers, initialDraft, visibleSteps, type CardDraft } from "../../model/thread-cards";
import { appendTranscript, type DictationEnv } from "../../model/dictation";
import { ASK_NOTE_FIELD, askDraftKey, clearAskDrafts, loadAskDrafts } from "../../model/ask-drafts";
import { createDrafts, type Drafts } from "../../model/drafts";
import { MicButton } from "../mic-button";
import { useBlobUrl } from "../use-blob-url";
import { useDictation } from "../use-dictation";
import {
  closeAskNote,
  openAskNote,
  setAskAction,
  setAskDock,
  setAskInline,
  setAskInlineSink,
  setAskNote,
  useAskNote,
} from "../../../../shared/chat-bar/ask-note";

const NOTE_DEBOUNCE_MS = 400;
const heldText = (d: string | undefined): string | null =>
  d === "queued" ? "Held until the other cards are answered. You can still change it." : d === "steered" ? "Sent into the running turn." : null;
const errorText = (e: unknown, fallback: string): string => {
  const x = e as { status?: number; message?: string } | null;
  if (x?.status === 409) return "The questions changed, check your answers.";
  if (x?.status === 404) return "This question set is gone.";
  return x?.message || fallback;
};

/** What one card keeps while the owner looks at another (TH-11.18). */
export interface KeptAsk {
  draft: CardDraft;
  page: number;
  note: string;
}

export interface AskSheetProps {
  /** The bar frames the sheet itself (old chat bar look): no card border or rounding of its own. */
  bare?: boolean;
  /** The card belongs to another thread: Skip goes to that thread through the v1 skip op. */
  skipForeign?: boolean;
  /** The dictation environment; with it the note gets a mic (TH-11.20). */
  dictationEnv?: DictationEnv;
  /** State kept from an earlier visit; fields the server answered meanwhile win over it. */
  kept?: KeptAsk;
  /** Called on leaving the card (unmount) with the latest state. */
  onKeep?(k: KeptAsk): void;
  threadId: string;
  pending: PendingCard;
  /** Called when the owner puts the questions away; the note typed so far is handed back to be kept as a draft. */
  onCollapse?(note: string): void;
  /** The thread's draft store: one store for the hand-off and the field drafts, so both land in one write and never overwrite each other. */
  drafts?: Drafts;
  onSkip?(): void;
  /** Several paged asks wait (oldest first): the cursor is held by call id in the host; prev/next wrap around. */
  queue?: { index: number; total: number; who: string; onPrev(): void; onNext(): void };
}

export function AskSheet({
  threadId,
  pending,
  onCollapse,
  drafts: sharedDrafts,
  onSkip,
  queue,
  kept,
  onKeep,
  dictationEnv,
  skipForeign,
  bare,
}: AskSheetProps): ReactNode {
  const { card, callId } = pending;
  const save = useSaveCardPage(threadId, callId);
  const noteSave = useCardNote(threadId, callId);
  const submit = useSubmitCard(threadId, callId);
  const skipOther = useSkipCard(threadId, callId);
  const bind = useBindCardText(threadId, callId);
  const [picked, setDraft] = useState<CardDraft>(() => {
    const server = initialDraft(card, pending.pageAnswers ?? pending.draft);
    if (!kept) return server;
    const served = pending.pageAnswers ?? pending.draft ?? {};
    const own = Object.fromEntries(Object.entries(kept.draft).filter(([id]) => !(id in served)));
    return { ...server, ...own };
  });
  // Text typed in an in-place answer box counts as that question's answer at once (applyTyped); Send binds it (and its images) on the wolf.
  const [answering, setAnswering] = useState<string | null>(null);
  // Submit was pressed and the card has not moved on yet: the whole panel is greyed and locked (an error restores it).
  const [submitting, setSubmitting] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [inlineError, setInlineError] = useState<Record<string, string>>({});
  const [skippedIds, setSkippedIds] = useState<ReadonlySet<string>>(new Set());
  const api = useThreadApi();
  const files = useRef(new Map<string, Attachments>());
  const filesFor = (qid: string): Attachments | undefined => {
    if (!api?.uploadAttachment) return undefined;
    let a = files.current.get(qid);
    if (!a) {
      a = createAttachments((f) => api.uploadAttachment!(threadId, f));
      files.current.set(qid, a);
    }
    return a;
  };
  const draft: CardDraft = useMemo(() => applyTyped(card.fields, picked, typed), [card, picked, typed]);
  const [page, setPage] = useState(kept?.page ?? pending.pageIndex ?? 0);
  // TH-11.21: a page the server moved (another tab, a reload) is followed; an unchanged value leaves the local page alone.
  const serverPage = useRef(pending.pageIndex ?? 0);
  useEffect(() => {
    const now = pending.pageIndex ?? 0;
    if (now !== serverPage.current) {
      serverPage.current = now;
      setPage(now);
    }
  }, [pending.pageIndex]);
  const [note, setNote] = useState(kept?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setAnswering(null);
    setSkippedIds(new Set());
  }, [page, callId]);
  const [armed, setArmed] = useState(false);
  const [held, setHeld] = useState<string | null>(null);
  const sending = useRef(false);
  // A note cleared by submit or collapse is not saved again (the card is gone or already answered).
  const skipNoteSave = useRef(false);
  const submitted = useRef(false);
  // TH-11.18: the latest state is handed to the host when this card is left.
  const latest = useRef<KeptAsk>({ draft: picked, page, note });
  latest.current = { draft: picked, page, note };
  useEffect(() => () => onKeep?.(latest.current), []); // oxlint-disable-line react-hooks/exhaustive-deps
  // Dictated words join the latest note (read through a ref so a flush right after a keystroke loses nothing).
  const noteRef = useRef(note);
  noteRef.current = note;
  // TH-14.49/.91: the bar's composer is this note while the sheet is open (shared store, keyed by thread and call id); an edit in either place shows in the other.
  const shared = useAskNote(threadId, callId);
  useEffect(() => {
    openAskNote(threadId, callId, noteRef.current);
    return () => closeAskNote(threadId, callId);
  }, [threadId, callId]);
  // TH-01.29: the page routes a file drop to the inline answer or the note when they are open; a drop on the note is refused (the note takes no images).
  useEffect(() => {
    setAskInline(threadId, callId, answering !== null);
  }, [answering, threadId, callId]);
  // A file dropped on the page lands in the open answer box (TH-01.29).
  useEffect(() => {
    if (answering === null) return;
    setAskInlineSink(threadId, callId, (fs) => filesFor(answering)?.add(fs));
    return () => setAskInlineSink(threadId, callId, null);
  }, [answering, threadId, callId]); // oxlint-disable-line react-hooks/exhaustive-deps
  // A refetch or an ask_revise brings the card again: local answers that still fit stay, the rest follow the wolf.
  const seen = useRef(card);
  useEffect(() => {
    if (seen.current === card) return;
    seen.current = card;
    setDraft((d) => reconcile(pending, d));
    const kept = pruneLocal(
      card.fields.map((f) => f.id),
      { typed, answering, skippedIds, inlineError, files: files.current },
    );
    setTyped(kept.typed);
    setAnswering(kept.answering);
    setSkippedIds(kept.skippedIds);
    setInlineError(kept.inlineError);
    files.current = kept.files;
  }, [card, pending]); // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setAskNote(threadId, callId, note);
  }, [note]); // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (shared !== undefined && shared !== noteRef.current) {
      noteRef.current = shared;
      setNote(shared);
    }
  }, [shared]);
  const dictation = useDictation(dictationEnv, (words) => {
    const next = appendTranscript(noteRef.current, words);
    noteRef.current = next;
    setNote(next);
  });
  // Every text field (answer boxes and the note) keeps a draft per thread + ask call + field until Submit, across closing the bar, switching threads and a reload.
  const draftPort = useDraftPort();
  const askDrafts = useMemo(() => sharedDrafts ?? createDrafts(draftPort), [sharedDrafts, draftPort]);
  // A note handed to the thread's draft is flushed by the hand-off together with the field drafts (one write); the unmount flush would add a second.
  const handedOff = useRef(false);
  const fieldIds = useMemo(() => card.fields.map((f) => f.id), [card]);
  const restored = useRef(false);
  useEffect(() => {
    let live = true;
    void loadAskDrafts(askDrafts, threadId, callId, fieldIds).then((saved) => {
      if (!live) return;
      const { [ASK_NOTE_FIELD]: savedNote, ...fields } = saved;
      setTyped((t) => ({ ...fields, ...t }));
      if (savedNote && noteRef.current === "") {
        noteRef.current = savedNote;
        setNote(savedNote);
      }
      restored.current = true;
    });
    return () => {
      live = false;
    };
  }, [askDrafts, threadId, callId]); // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (restored.current) for (const [id, t] of Object.entries(typed)) askDrafts.set(askDraftKey(threadId, callId, id), t);
  }, [typed]); // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (restored.current && !submitted.current) askDrafts.set(askDraftKey(threadId, callId, ASK_NOTE_FIELD), note);
  }, [note]); // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      if (!handedOff.current) void askDrafts.flush();
    },
    [askDrafts],
  );
  const steps = visibleSteps(card, draft);
  const cur = clampPage(page, steps.length);
  const missing = missingNames(card, draft, cur);
  const last = cur >= steps.length - 1;
  const key = stepsKeyOf(card);
  const busy = save.busy || submit.busy || submitting;
  // TH-14.102/.104: a brief has no questions (OK acknowledges it); one required confirm (task_done) cannot be skipped or waved through with a note.
  const brief = card.fields.length === 0 ? card.brief : undefined;
  const onlyField = card.fields.length === 1 ? card.fields[0] : undefined;
  const required = onlyField?.kind === "confirm" && !onlyField.optional;

  // The note is saved 400 ms after the last keystroke as a best-effort draft: a failed save stays silent (the note is kept here and Submit sends it); never while a submit is in flight (wolfd has claimed the card).
  useEffect(() => {
    if (submit.busy || submitted.current) return;
    if (skipNoteSave.current) {
      skipNoteSave.current = false;
      return;
    }
    const t = setTimeout(() => {
      void noteSave.run(note === "" ? {} : { text: note });
    }, NOTE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [note]); // oxlint-disable-line react-hooks/exhaustive-deps
  const missingKey = missing.join(",");
  useEffect(() => setArmed(false), [note, cur, missingKey]);

  const move = async (to: number) => {
    const from = cur;
    if (picked !== draft) {
      setDraft(draft);
      setTyped({});
      setAnswering(null);
    }
    setPage(to);
    const r = await save.run({
      page: from,
      body: { answers: draftAnswers({ ...card, fields: steps[from]?.fields ?? [] }, draft, skippedIds), goto: to, stepsKey: key },
    });
    if (!r.ok) {
      setPage(from);
      setError(errorText(r.error, `Could not save the page (${(r.error as { status?: number }).status ?? "error"}).`));
    } else setError(null);
  };
  /** Send in an answer box: the text and ready images bind to the question on the wolf; the answer shows here at once. */
  // The hub is unreachable (the connection banner's "changes are off"): a real answer is kept and says why; the dev demo card never uses the hub.
  const conn = useRuntime().connection;
  const link = useSyncExternalStore(
    conn?.subscribe ?? (() => () => {}),
    () => conn?.get().status ?? "connected",
    () => "connected",
  );
  const offline = link !== "connected" && link !== "connecting" && callId !== DEMO_CALL_ID;
  const sendInline = async (qid: string) => {
    if (offline) {
      setInlineError((e) => ({ ...e, [qid]: "Offline: changes are off until the hub answers. Your answer is kept." }));
      return;
    }
    const f = card.fields.find((x) => x.id === qid);
    const chips = files.current.get(qid);
    const text = (typed[qid] ?? "").trim();
    const refs = chips?.take();
    if (!f || refs === null || (text === "" && !refs?.length)) return;
    const ids = (refs ?? []).map((r) => r.id);
    const parts = f.kind === "multi" ? multiParts(draft[qid]) : undefined;
    const others = parts && text !== "" && !parts.custom.includes(text) ? [...parts.custom, text] : parts?.custom;
    const body = parts
      ? { picked: parts.picked, others: others ?? [], stepsKey: key, ...(ids.length ? { attachments: ids } : {}) }
      : { text, stepsKey: key, ...(ids.length ? { attachments: ids } : {}) };
    const r = await bind.run({ qid, body: body as never });
    if (!r.ok) {
      setInlineError((e) => ({ ...e, [qid]: errorText(r.error, "Could not save the answer.") }));
      return;
    }
    setInlineError(({ [qid]: _x, ...rest }) => rest);
    chips?.clear();
    setTyped(({ [qid]: _t, ...rest }) => rest);
    setDraft((d) => {
      const base = text !== "" ? applyTyped(card.fields, d, { [qid]: text })[qid] : d[qid];
      const all = [...imagesOf(d[qid]), ...ids];
      return base ? { ...d, [qid]: withImages(base, all) } : d;
    });
    if (f.kind !== "multi") setAnswering(null);
  };
  const send = async () => {
    if (sending.current) return; // one Send posts once
    if (missing.length > 0) {
      if (required || note.trim() === "") return;
      if (!armed) {
        setArmed(true);
        return;
      }
    }
    sending.current = true;
    setSubmitting(true);
    setAnswering(null); // the composer goes back to the bar
    // The answers show as a Queued row above the bar until the submit settles.
    const untrack = api ? sessionEntry(api, threadId).session.trackPendingAnswers(callId, Object.keys(draftAnswers(card, draft, skippedIds)).length) : () => {};
    try {
      const answers = draftAnswers(card, draft, skippedIds);
      const r = await submit.run({ answers, stepsKey: key, ...(note.trim() ? { note: { text: note.trim() } } : {}) });
      if (r.ok) {
        if (api) approvePicks(api, threadId, pending, answers);
        submitted.current = true;
        wantedAnswered(callId);
        void clearAskDrafts(askDrafts, threadId, callId, fieldIds);
        skipNoteSave.current = note !== "";
        setNote("");
        setError(null);
        setHeld(heldText((r.data as { disposition?: string } | null)?.disposition));
      } else {
        setSubmitting(false);
        setError(errorText(r.error, "Could not send. Your note and answers are kept."));
        const newer = !skipForeign && !!queue && queue.index < queue.total - 1;
        if ((r.error as { status?: number }).status === 404) wantedRefused(callId, newer ? "Replaced by a newer question" : undefined);
      }
    } finally {
      untrack();
      sending.current = false;
    }
  };
  const label = armed ? "Send anyway?" : brief ? "OK" : actionLabel(cur, steps.length);
  const ariaLabel = armed ? `Send anyway? ${missingHint(missing, true)}` : label;
  const answered =
    skippedIds.size > 0 ||
    Object.values(typed).some((t) => t.trim() !== "") ||
    Object.values(draftAnswers(card, draft, skippedIds)).some((x) =>
      Array.isArray(x.value) ? x.value.length > 0 : typeof x.value === "string" ? x.value !== "" : true,
    );
  const disabled = busy || (missing.length > 0 && (required || note.trim() === ""));
  // In the bar the composer is the note box and its send button is this Next / Submit (old chat bar).
  const press = useRef<() => void>(() => {});
  press.current = () => (last ? void send() : void move(cur + 1));
  useEffect(() => {
    if (!bare) return;
    setAskAction(threadId, callId, { label, ariaLabel, disabled, busy, answered, press: () => press.current() });
  }, [bare, threadId, callId, label, ariaLabel, disabled, busy, answered]);
  useEffect(() => () => setAskAction(threadId, callId, null), [threadId, callId]);
  // The bar's composer docks into the open answer: the text, images and mic it carries are this question's, and its send saves the answer (no thread message).
  const dockOps = useRef({ send: (_q: string) => {}, close: () => {} });
  dockOps.current = { send: (q) => void sendInline(q), close: () => setAnswering(null) };
  const answeringField = answering === null ? undefined : card.fields.find((f) => f.id === answering);
  const answeringText = answering === null ? "" : (typed[answering] ?? "");
  const answeringError = answering === null ? undefined : inlineError[answering];
  useEffect(() => {
    if (!answeringField) {
      setAskDock(threadId, callId, null);
      return;
    }
    const qid = answeringField.id;
    setAskDock(threadId, callId, {
      qid,
      label: replyLabel(answeringField),
      text: answeringText,
      files: filesFor(qid),
      error: answeringError,
      busy: bind.busy,
      onText: (v) => setTyped((t) => ({ ...t, [qid]: v })),
      onCommit: () => dockOps.current.send(qid),
      onClose: () => dockOps.current.close(),
    });
    return () => setAskDock(threadId, callId, null);
  }, [answeringField, answeringText, answeringError, bind.busy, threadId, callId]); // oxlint-disable-line react-hooks/exhaustive-deps
  return (
    <section
      role="group"
      aria-label={card.title ?? "Questions waiting"}
      data-testid="ask-sheet"
      aria-busy={submitting || undefined}
      data-call-id={callId}
      data-page={cur}
      className={cn("flex min-h-0 flex-col overflow-hidden bg-card max-md:overflow-clip text-sm text-card-foreground", !bare && "rounded-xl border")}
    >
      <div
        role="progressbar"
        aria-label="Progress through the questions"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPercent(card, draft)}
        data-testid="ask-progress"
        className="h-0.5 w-full shrink-0 bg-border"
      >
        <div className="h-full bg-(color:--wolf-accent,var(--primary)) transition-[width]" style={{ width: `${progressPercent(card, draft)}%` }} />
      </div>
      <header className="flex shrink-0 items-center justify-between gap-2 border-b pb-2.5 pt-3 pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]">
        <span className="flex min-w-0 items-center gap-1">
          {cur > 0 && (
            <button
              type="button"
              data-testid="ask-back"
              disabled={busy}
              onClick={() => void move(cur - 1)}
              className="-ml-1.5 flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 font-ui text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 max-md:min-h-11 max-md:min-w-11 max-md:justify-center"
            >
              <ChevronLeftIcon aria-hidden className="size-3.5" />
              Back
            </button>
          )}
          <span data-testid="ask-page-title" className="truncate text-sm font-semibold">
            {steps[cur]?.title ?? card.title ?? "Questions waiting"}
          </span>
          {pending.source?.kind === "tool" && !(queue && queue.total >= 2) && (
            <span data-testid="ask-source" className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {pending.source.label}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {queue && queue.total > 1 && (
            <span data-testid="ask-queue" className="flex items-center gap-0.5 font-ui text-xs text-muted-foreground">
              <button
                type="button"
                aria-label="Previous question set"
                onClick={queue.onPrev}
                className="flex size-6 items-center justify-center rounded-md hover:bg-accent max-md:min-h-11 max-md:min-w-11"
              >
                <ChevronLeftIcon aria-hidden className="size-3.5" />
              </button>
              <span className="min-w-0 truncate">
                {queue.index + 1} of {queue.total} · {queue.who}
              </span>
              <button
                type="button"
                aria-label="Next question set"
                onClick={queue.onNext}
                className="flex size-6 items-center justify-center rounded-md hover:bg-accent max-md:min-h-11 max-md:min-w-11"
              >
                <ChevronRightIcon aria-hidden className="size-3.5" />
              </button>
            </span>
          )}
          {!brief && (
            <span data-testid="ask-page-count" className="font-ui text-xs text-muted-foreground">
              {cur + 1} of {steps.length}
            </span>
          )}
          {onCollapse && (
            <button
              type="button"
              data-testid="ask-collapse"
              disabled={busy}
              aria-label="Collapse the questions"
              onClick={() => {
                if (note.trim() !== "") {
                  handedOff.current = true;
                  askDrafts.set(askDraftKey(threadId, callId, ASK_NOTE_FIELD), "");
                }
                onCollapse(note);
                skipNoteSave.current = note !== "";
                setNote("");
                void noteSave.run({});
              }}
              className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:min-h-11 max-md:min-w-11"
            >
              <ChevronDownIcon aria-hidden className="size-4" />
            </button>
          )}
        </span>
      </header>
      <div
        data-testid="ask-body"
        key={cur}
        className={cn(
          "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-safe:duration-200 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4",
          submitting && "pointer-events-none opacity-50",
        )}
      >
        {brief && <p className="font-medium">{brief.headline}</p>}
        {(steps[cur]?.fields ?? []).map((f) => {
          const n = card.fields.findIndex((x) => x.id === f.id) + 1;
          const labelId = `ask-${callId}-${f.id}-label`;
          const skipped = skippedIds.has(f.id) && !draft[f.id];
          const unskip = () =>
            setSkippedIds((x) => {
              const m = new Set(x);
              m.delete(f.id);
              return m;
            });
          const skipIt = () => {
            setDraft((d) => {
              const { [f.id]: _g, ...rest } = d;
              return rest;
            });
            setTyped(({ [f.id]: _t, ...rest }) => rest);
            setSkippedIds((x) => new Set(x).add(f.id));
          };
          const chips = filesFor(f.id);
          const unsent = { text: typed[f.id] ?? "", images: chips?.items().length ?? 0 };
          const composer =
            answering === f.id ? <AskDockSlot threadId={threadId} callId={callId} label={replyLabel(f)} onClose={() => setAnswering(null)} /> : null;
          const diagram = (f as { diagram?: string }).diagram;
          const diagramSrc = diagram && api?.diagramUrl ? api.diagramUrl(threadId, diagram) : undefined;
          return (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a skipped question brings itself back on click; the Answer button is the keyboard path
            <section
              key={f.id}
              data-testid="ask-question"
              data-qid={f.id}
              data-skipped={skipped ? "true" : undefined}
              onClick={skipped && !busy ? unskip : undefined}
              className={cn(
                "relative rounded-lg",
                skipped && "cursor-pointer",
                answering === f.id && "ring-1 ring-(color:--wolf-accent,var(--primary)) ring-offset-4 ring-offset-card",
              )}
            >
              <div data-testid="ask-question-header" className="mb-2 flex items-start justify-between gap-2">
                <div
                  id={labelId}
                  className={cn("flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-sm font-medium [overflow-wrap:anywhere]", skipped && "opacity-50")}
                >
                  <MessageResponse disallowedElements={["img"]}>{escapeRawHtml(f.label)}</MessageResponse>
                  {f.optional && (
                    <span className="rounded-full bg-accent px-1.5 py-px font-ui text-[10px] font-normal uppercase tracking-wider text-muted-foreground">
                      optional
                    </span>
                  )}
                </div>
                {(skipped || f.optional) && (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid={skipped ? "ask-unskip" : "ask-skip"}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (skipped) unskip();
                      else skipIt();
                    }}
                    className="-mt-1 shrink-0 rounded-md px-1.5 py-1 font-ui text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-md:-mt-3 max-md:flex max-md:min-h-11 max-md:min-w-11 max-md:items-center max-md:justify-center max-md:px-3"
                  >
                    {skipped ? "Answer" : "Skip question"}
                  </button>
                )}
              </div>
              <div className={cn(skipped && "opacity-50")}>
                {f.description && (
                  <div
                    data-testid="ask-context"
                    className="mb-2 min-w-0 max-w-full text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere] [&_table]:min-w-max [&_table]:[overflow-wrap:normal]"
                  >
                    <MessageResponse disallowedElements={["img"]}>{escapeRawHtml(f.description)}</MessageResponse>
                  </div>
                )}
                {diagram &&
                  (diagramSrc ? (
                    <AskDiagram src={diagramSrc} />
                  ) : (
                    <div data-testid="ask-diagram-missing" className="mb-2 rounded-xl border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
                      Diagram unavailable
                    </div>
                  ))}
                {skipped && (
                  <span data-testid="ask-skipped" className="mb-1 block font-ui text-[11px] text-muted-foreground">
                    Skipped
                  </span>
                )}
                <div data-testid="ask-choices" aria-disabled={skipped || undefined}>
                  <AskControl
                    field={f}
                    labelId={labelId}
                    qn={`Q${n}`}
                    locked={busy}
                    composer={composer}
                    unsent={unsent}
                    onReply={() => {
                      if (skipped) return unskip();
                      const bound = draft[f.id];
                      const t =
                        f.kind === "free-text" && typeof (bound as { value?: unknown } | undefined)?.value === "string"
                          ? (bound as { value: string }).value
                          : f.kind === "single" && (bound as { other?: boolean } | undefined)?.other === true
                            ? String((bound as { value: unknown }).value)
                            : "";
                      if (t !== "" && !(typed[f.id] ?? "")) setTyped((x) => ({ ...x, [f.id]: t }));
                      setAnswering(f.id);
                    }}
                    value={draft[f.id]}
                    onChange={(a) => {
                      if (skipped) return unskip();
                      if (f.kind === "multi") {
                        const before = multiParts(draft[f.id]).custom,
                          now = multiParts(a);
                        if (now.custom.length < before.length)
                          void bind.run({ qid: f.id, body: { picked: now.picked, others: now.custom, stepsKey: key } as never });
                      }
                      setDraft({ ...picked, [f.id]: a });
                    }}
                    onClear={() => {
                      if (skipped) return unskip();
                      const { [f.id]: _g, ...rest } = picked;
                      setDraft(rest);
                    }}
                  />
                </div>
                {imagesOf(draft[f.id]).length > 0 && <AskImages threadId={threadId} ids={imagesOf(draft[f.id])} read={api?.readAttachment} />}
              </div>
            </section>
          );
        })}
      </div>
      {bare ? (
        (error || held || missing.length > 0) && (
          <div className="flex shrink-0 flex-col gap-1 px-4 pb-3">
            {missing.length > 0 && (
              <p role="status" className="text-xs text-muted-foreground">
                {missingHint(missing, armed)}
              </p>
            )}
            {held && (
              <p role="status" className="text-xs text-muted-foreground">
                {held}
              </p>
            )}
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        )
      ) : (
        <div data-testid="ask-footer" className="flex shrink-0 flex-col gap-2 border-t bg-card p-3">
          <textarea
            aria-label="Add a note to your answers…"
            placeholder="Add a note to your answers…"
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-11 rounded-md border border-input bg-background p-2 text-sm"
          />
          {dictationEnv && (
            <div className="flex items-center gap-2">
              <MicButton wide phase={dictation.phase} keyMissing={dictation.keyMissing} onToggle={dictation.toggle} />
            </div>
          )}
          {missing.length > 0 && (
            <p role="status" className="text-xs text-muted-foreground">
              {missingHint(missing, armed)}
            </p>
          )}
          {held && (
            <p role="status" className="text-xs text-muted-foreground">
              {held}
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              aria-label={armed ? `Send anyway? ${missingHint(missing, true)}` : label}
              disabled={busy || (missing.length > 0 && (required || note.trim() === ""))}
              onClick={() => (last ? void send() : void move(cur + 1))}
              data-testid="ask-next"
              className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-md bg-(color:--wolf-accent,var(--primary)) px-4 font-medium text-primary-foreground disabled:opacity-50 md:min-h-9"
            >
              {submit.busy ? <Loader2Icon data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}
              {label}
            </button>
            {skipForeign && !onSkip && !required && (
              <button
                type="button"
                disabled={busy || skipOther.busy}
                onClick={() =>
                  void skipOther.run().then((r) => {
                    if (!r.ok) setError(errorText(r.error, "Could not skip."));
                    else {
                      wantedAnswered(callId);
                      if (api) approvePicks(api, threadId, pending, {});
                    }
                  })
                }
                className="min-h-11 rounded-md border border-input px-4 md:min-h-9"
              >
                Skip
              </button>
            )}
            {onSkip && !required && (
              <button type="button" disabled={busy} onClick={onSkip} className="min-h-11 rounded-md border border-input px-4 md:min-h-9">
                Skip
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function AskDiagram({ src }: { src: string }): ReactNode {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <div data-testid="ask-diagram-missing" className="mb-2 rounded-xl border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
        Diagram unavailable
      </div>
    );
  // oxlint-disable-next-line @next/next/no-img-element -- the console's relay URL
  return (
    <img
      data-testid="ask-diagram"
      src={src}
      alt="Diagram"
      onError={() => setFailed(true)}
      className="mb-2 max-h-72 w-full rounded-xl border bg-background object-contain"
    />
  );
}

/** Small thumbnails of the images bound to an answer, with an "N images" badge. */
function AskImages({
  threadId,
  ids,
  read,
}: {
  threadId: string;
  ids: string[];
  read: ((threadId: string, id: string) => Promise<Blob>) | undefined;
}): ReactNode {
  return (
    <div data-testid="ask-images" className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <span className="rounded-full bg-accent px-2 py-0.5 font-ui text-xs text-muted-foreground">
        {ids.length} image{ids.length === 1 ? "" : "s"}
      </span>
      {ids.map((id) => (
        <AskThumb key={id} threadId={threadId} id={id} read={read} />
      ))}
    </div>
  );
}
function AskThumb({ threadId, id, read }: { threadId: string; id: string; read: ((threadId: string, id: string) => Promise<Blob>) | undefined }): ReactNode {
  const [blob, setBlob] = useState<Blob | undefined>(() => localBlob(id));
  useEffect(() => {
    if (!blob && read) void fetchedBlob(id, (i) => read(threadId, i)).then(setBlob, () => {});
  }, [blob, id, read, threadId]);
  const url = useBlobUrl(blob);
  // oxlint-disable-next-line @next/next/no-img-element -- a blob: URL
  return url ? <img src={url} alt="" className="size-8 rounded-md border object-cover" /> : <span className="size-8 rounded-md border bg-muted" />;
}
