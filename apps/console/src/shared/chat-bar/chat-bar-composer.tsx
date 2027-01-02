"use client";
import { pinToComposer as pinToComposerBack, clearPins, getPins, subscribePins, unpin, withPins } from "../../shared/workspaces/pin-bus";

/**
 * The expanded bar's input half (field, draft, attachments, send, stop). ChatBar mounts it only while the bar is open and not on the attached
 * thread's own page, so the draft never runs beside the page composer; on every mount it re-reads the draft, so text typed on the page shows here.
 *
 * Built over the thread system's pieces (attachments model, drafts, key rules, AttachmentChips) with the bar's own layout. It does not use the
 * thread page's Composer: that one owns its dictation run, and the bar's run must outlive this component (it unmounts when the bar shrinks).
 * `dictation` therefore comes from ChatBar (`useBarDictation`); this component shows its strip and registers where the transcript lands.
 *
 * The phone is voice-first: with nothing to send the send button is a large mic, the field is a "Tap to type, or talk" button until it is
 * opened or has text, and while a run is live the transcript heard so far stands where the field is (with the meter).
 * Space (hold to dictate and send on release) fires `wolfpack:dictation-autosend`, which this composer answers for its own thread.
 *
 * Docked into a questionnaire field (`answerDock`): the form renders into the field's slot and its text, images, mic, paste/drop and send are that
 * answer's; the bar's own thread draft and chips are left exactly as they were, and come back when the dock goes away.
 */
import { createPortal } from "react-dom";
import { ArrowUpIcon, Loader2Icon, PaperclipIcon, SquareIcon, XIcon } from "lucide-react";
import type { Attachment, PendingCard } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { bindingForAction, formatBinding } from "../ui/keyboard";
import type { AttachedRef } from "../thread/chat-bar";
import { appendTranscript } from "../../systems/thread/model/dictation";
import { createAttachments, PICKER_ACCEPT } from "../../systems/thread/model/attachments";
import { isSupersedable } from "./chat-bar-cards";
import { keyAction, mergeEdit, mergeRestore, replaceHint, staysOpen } from "../../systems/thread/model/composer-rules";
import type { Drafts } from "../../systems/thread/model/drafts";
import type { ThreadSession } from "../../systems/thread/model/session";
import { AttachmentChips } from "../../systems/thread/views/attachment-chips";
import { cn } from "../ui/cn";
import { useAttachedThread } from "./attached-thread";
import type { AskAction, AskDock } from "./ask-note";
import { useRegisterBarDrop } from "./bar-drop";
import { DICTATION_KEYLESS, DictationMicButton, ElapsedTime, LiveMeter, openDeepgramKeyInPack, setDictationFocus, type BarDictation } from "./bar-dictation";
import { DICTATION_AUTOSEND_EVENT, setSpaceContext } from "./space-dictation";
import { useComposerTriggers } from "./trigger-menu/use-composer-triggers";

const isTouch = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export interface ChatBarComposerProps {
  /** The bar is the thread page's composer (docked): the page hands its drops to this composer. */
  docked?: boolean;
  /** The phone dock. */
  phone?: boolean;
  target: AttachedRef;
  title: string;
  /** The attached thread's open cards (paged asks included): the hint says what a typed message does to them. */
  openCards?: readonly (Pick<PendingCard, "source"> & { card: { tool: string; paged?: boolean } })[];
  /** A card is open: the send button reads "Reply instead". */
  cardOpen?: boolean;
  /** True while a send is in flight (the swap pill waits, so a failed send still has this composer to restore into). */
  onSending?: (v: boolean) => void;
  /** A free-text send went out: open cards are superseded, except a questionnaire that stays. */
  onReplied?: () => void;
  /** The bar's own dictation run. */
  dictation: BarDictation;
  /** Where the finished transcript lands while this composer is mounted (null on unmount; ChatBar then writes the draft). */
  registerAppend: (fn: ((t: string) => void) | null) => void;
  /** The thread's Steer setting (default on): off, the busy send action reads "Queue". */
  steerOn?: boolean;
  /** The attached thread's shared session. */
  session: Pick<ThreadSession, "send" | "steer" | "abort">;
  /** The session's own turn is running (streaming or submitted): the bar steers even when the thread list still reads idle. */
  running?: boolean;
  /** Where a send the wolf refused comes back to (the shared session's onSendFailed lands here; null on unmount). */
  /** An edited queued message comes back: the text goes first (then a blank line, then the draft), the chips return, the field takes focus. */
  registerEdit?: (fn: ((text: string, attachments?: readonly Attachment[]) => void) | null) => void;
  registerRestore?: (fn: ((text: string, attachments?: readonly Attachment[]) => void) | null) => void;
  /** The shared session's own send error (a refused send, "A turn is already running"): shown above the field. */
  sendError?: string | null;
  /** Uploads one image to the attached thread. Absent: attaching is off. */
  upload?: (file: File) => Promise<Attachment>;
  drafts: Drafts;
  /** A paged ask waits (TH-14.25, .49, .112): the field writes the ask's note instead of the draft, and nothing is sent from here. */
  /** The sheet's open answer (a free-text or Other field) the composer is docked into. Wins over noteMode. */
  answerDock?: AskDock;
  noteMode?: {
    /** The open sheet's Next / Submit: with nothing typed the send button is it. The bar's text is never the questionnaire's note: it stays a thread message. */ action?: AskAction;
  };
}

export default function ChatBarComposer({
  docked = false,
  phone = false,
  target,
  title,
  cardOpen = false,
  openCards = [],
  sendError = null,
  running = false,
  steerOn = true,
  registerRestore,
  registerEdit,
  onSending,
  onReplied,
  dictation,
  registerAppend,
  session,
  upload,
  drafts,
  noteMode,
  answerDock,
}: ChatBarComposerProps) {
  const api = useAttachedThread()!;
  const busy = api.working || running;
  const key = target.threadId;
  // An open ask: the bar stays a chat line to the thread (a message closes the questions, unless they stay open). With nothing answered yet, or questions that stay open, typing makes Send a plain message; otherwise the button is Submit and the bar's text is left alone.
  const closesAsk = openCards?.some((c) => c.card.paged === true && isSupersedable(c));
  const plain = !!noteMode?.action && (!noteMode.action.answered || !closesAsk);
  // Docked into an answer, the composer is that answer's, never the note: its Done must not be swallowed by note mode.
  const [draftValue, setValue] = useState("");
  const pins = useSyncExternalStore(subscribePins, getPins, getPins);
  const dock = answerDock;
  const dockRef = useRef(dock);
  dockRef.current = dock;
  const value = dock ? dock.text : draftValue;
  const valueRef = useRef("");
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const chips = useMemo(() => createAttachments((f) => (upload ? upload(f) : Promise.reject(new Error("Attaching is not available.")))), [upload]);
  useEffect(() => () => chips.clear(), [chips, key]);
  const ownItems = useSyncExternalStore(chips.subscribe, chips.items, chips.items);
  const shown = dock ? dock.files : chips;
  const noItems: ReturnType<typeof chips.items> = [];
  const shownItems = useSyncExternalStore(shown?.subscribe ?? ((): (() => void) => () => {}), shown?.items ?? (() => noItems), shown?.items ?? (() => noItems));
  const items = dock ? shownItems : ownItems;
  const waiting = !dock && api.pageAttachments?.threadId === target.threadId && items.length === 0 ? api.pageAttachments.count : 0;
  const text = value.trim();
  const plainHint = `Message the thread (${closesAsk ? "closes the questions" : "questions stay open"})`;
  const hint = dock ? null : plain ? (text !== "" ? plainHint : null) : replaceHint(openCards.filter((c) => staysOpen(c) || isSupersedable(c)));
  // The count of images held (error chips excluded) is the thread's pending attachments, as the page composer published it (TH-01.35).
  const pending = ownItems.filter((c) => c.status !== "error").length;
  const { setPageAttachments } = api;
  useEffect(() => {
    setPageAttachments(key, pending);
    return () => setPageAttachments(key, 0);
  }, [setPageAttachments, key, pending]);
  const canSend = !dock && (text !== "" || items.length > 0 || pins.length > 0);
  const held = canSend && (api.pending || chips.take() === null);

  const put = useCallback(
    (next: string) => {
      valueRef.current = next;
      setValue(next);
      drafts.set(key, next);
    },
    [drafts, key],
  );

  const triggers = useComposerTriggers({ target, text: value, onText: put, fieldRef, off: !!dock || dictation.active });

  // Every mount re-reads the saved draft; what was typed before it loaded wins.
  useEffect(() => {
    let gone = false;
    valueRef.current = "";
    setValue("");
    void drafts.load(key).then((saved) => {
      if (!gone && saved !== "" && valueRef.current === "") {
        valueRef.current = saved;
        setValue(saved);
      }
    });
    return () => {
      gone = true;
      void drafts.flush();
    };
  }, [drafts, key]);

  // Dictation: the transcript lands here while mounted; starting a run moves the caret into the field.
  useEffect(() => {
    registerAppend((words) => {
      const d = dockRef.current;
      if (d) {
        d.onText(appendTranscript(d.text, words));
        return;
      }
      put(appendTranscript(valueRef.current, words));
    });
    return () => registerAppend(null);
  }, [registerAppend, put]);
  useEffect(() => {
    setDictationFocus(() => {
      const el = fieldRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => setDictationFocus(null);
  }, []);

  // A drop on the bar (or, docked, anywhere on the page) attaches here.
  const addFiles = useCallback(
    (files: File[]) => {
      const d = dockRef.current;
      if (d) d.files?.add(files);
      else chips.add(files);
    },
    [chips],
  );
  useRegisterBarDrop(addFiles, docked);

  // A send the wolf refused (busy, offline): the text and images come back, then whatever was typed since.
  useEffect(() => {
    registerRestore?.((failed, attachments) => {
      put(mergeRestore(failed, valueRef.current));
      if (attachments?.length) chips.restore(attachments);
    });
    return () => registerRestore?.(null);
  }, [registerRestore, put, chips]);
  useEffect(() => {
    registerEdit?.((queued, attachments) => {
      put(mergeEdit(queued, valueRef.current));
      if (attachments?.length) chips.restore(attachments);
      requestAnimationFrame(() => {
        const el = fieldRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(el.value.length, el.value.length);
      });
    });
    return () => registerEdit?.(null);
  }, [registerEdit, put, chips]);

  const send = useCallback(async () => {
    if (sending.current || api.pending) return;
    const pinned = getPins();
    const out = withPins(valueRef.current.trim(), pinned);
    const refs = chips.take();
    if (refs === null || (out === "" && refs.length === 0)) return;
    sending.current = true;
    put("");
    clearPins();
    chips.clear();
    setError(null);
    api.markSent();
    onSending?.(true);
    try {
      if (busy) await session.steer(out, refs.length ? refs : undefined);
      else await session.send({ text: out, ...(refs.length ? { attachments: refs } : {}) });
      onReplied?.();
    } catch {
      api.clearSent();
      setError("Could not send.");
      pinned.forEach((x) => pinToComposerBack(x));
      put(mergeRestore(out, valueRef.current));
      if (refs.length) chips.restore(refs);
    } finally {
      sending.current = false;
      onSending?.(false);
    }
  }, [api, busy, chips, onReplied, onSending, put, session]);

  // Space-hold dictation: the press names this thread and the draft (typed text means Space is typing); the release fires the autosend for it.
  const sendRef = useRef<() => Promise<void>>(async () => {});
  sendRef.current = send;
  useEffect(() => {
    setSpaceContext(() => ({ thread: { wolf: target.wolf, threadId: target.threadId }, draft: valueRef.current }));
    return () => setSpaceContext(null);
  }, [target.wolf, target.threadId]);
  useEffect(() => {
    const onAutosend = (e: Event) => {
      const k = (e as CustomEvent<{ wolf?: string; threadId?: string } | null>).detail;
      if (!k || k.wolf !== target.wolf || k.threadId !== target.threadId) return;
      void sendRef.current();
    };
    window.addEventListener(DICTATION_AUTOSEND_EVENT, onAutosend);
    return () => window.removeEventListener(DICTATION_AUTOSEND_EVENT, onAutosend);
  }, [target.wolf, target.threadId]);

  // Send while dictating only finishes the run (its last words land in the field); the next press sends.
  const act = (a: "send" | "stop" | "none") => {
    if (a === "none") return;
    if (dictation.active) return void dictation.finish();
    if (dock) return void dock.onCommit();
    if (a === "stop") return void session.abort();
    void send();
  };

  const placeholder = dock ? "Your answer…" : phone ? `Message ${target.wolf}…` : `Message ${title}…`;
  const stopMode = busy && !canSend && !dictation.active;
  // The send button is accent ("go") only with something to send; empty it is a muted round button.
  const go = !noteMode && !dock && canSend && !held;
  const canAttach = dock ? !!dock.files : !!upload;
  const keyless = dictation.error === DICTATION_KEYLESS || dictation.keyMissing;
  const dictate = () => {
    if (keyless) {
      dictation.clearError();
      openDeepgramKeyInPack();
    } else dictation.toggle();
  };
  const body = (
    <>
      {dock?.error && (
        <p role="alert" className="px-3 pt-1 font-ui text-xs text-destructive">
          {dock.error}
        </p>
      )}
      {(error ?? sendError) && (
        <p role="alert" className="px-3 pt-1 font-ui text-xs text-destructive">
          {error ?? sendError}
        </p>
      )}
      {hint && (
        <p data-testid="replace-hint" className="px-3 pt-1 font-ui text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {waiting > 0 && (
        <p data-testid="chat-bar-attachments-waiting" className="px-3 pt-1 font-ui text-xs text-muted-foreground">
          {waiting} attachment{waiting === 1 ? "" : "s"} waiting in the thread
        </p>
      )}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- container handles bubbled keys/clicks for its focusable children */}
      <form
        data-chat-composer=""
        data-ask-note={noteMode ? "" : undefined}
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          // Esc while the transcript shows (focus anywhere in the form) cancels the run, like Esc in the field.
          if (e.key === "Escape" && dictation.active) {
            e.preventDefault();
            e.stopPropagation();
            dictation.cancel();
          }
        }}
        className="flex flex-col gap-1.5 px-2 pt-2 pb-2"
      >
        <AttachmentChips compact items={items} onRemove={(k) => (dock ? dock.files?.remove(k) : chips.remove(k))} />
        {pins.length > 0 && (
          <ul aria-label="Pinned changes" className="flex flex-wrap gap-1.5">
            {pins.map((p) => (
              <li key={p.text} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-secondary/60 py-0.5 pl-3 pr-0.5 text-xs">
                <span className="truncate font-mono" title={p.label}>
                  {p.label}
                </span>
                <button
                  type="button"
                  aria-label={`Remove pin ${p.text}`}
                  onClick={() => unpin(p.text)}
                  className="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent"
                >
                  <XIcon aria-hidden className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {/* One input pill, one step darker than the bar: mic, text (borderless), paperclip, round send. The bar's own outline is the only border. */}
        <div
          ref={triggers.anchorRef}
          data-testid="input-pill"
          className="group/pill flex min-h-12 items-center gap-1.5 rounded-md bg-background py-1 pr-1.5 pl-1"
        >
          <DictationMicButton dictation={dictation} />
          {dictation.active && (
            <>
              <div data-testid="dictation-waveform" className="flex h-8 min-w-0 flex-1 items-center px-1.5">
                <LiveMeter dictation={dictation} barClass="bg-destructive" className="flex h-8 min-w-0 flex-1 items-center gap-[3px]" />
              </div>
              <ElapsedTime active />
            </>
          )}
          <textarea
            ref={fieldRef}
            data-testid="chat-bar-field"
            rows={1}
            value={value}
            aria-label="Message"
            placeholder={placeholder}
            className={cn(
              "field-sizing-content max-h-48 min-h-9 min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-2 text-base outline-none placeholder:text-muted-foreground md:text-sm",
              dictation.active && "hidden",
            )}
            {...triggers.fieldProps}
            onChange={(e) => {
              triggers.onType(e.target);
              if (dock) dock.onText(e.target.value);
              else put(e.target.value);
            }}
            onSelect={(e) => triggers.onCaret(e.currentTarget)}
            onFocus={triggers.onFocus}
            onBlur={triggers.onBlur}
            onPaste={(e) => {
              if (!canAttach) return;
              const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
              if (files.length === 0) return;
              e.preventDefault();
              (dock ? dock.files : chips)?.add(files);
            }}
            onKeyDown={(e) => {
              if (triggers.onKeyDown(e)) return;
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
                e.preventDefault();
                dictate();
                return;
              }
              if (e.key === "Escape" && dictation.active) {
                e.preventDefault();
                dictation.cancel();
                return;
              }
              if (e.key === "Escape" && dock) {
                e.preventDefault();
                e.stopPropagation();
                dock.onClose();
                return;
              }
              const a = keyAction({
                key: e.key,
                shift: e.shiftKey,
                mod: e.metaKey || e.ctrlKey,
                busy,
                canSend: canSend || dictation.active || !!dock,
                touch: isTouch(),
                composing: e.nativeEvent.isComposing === true,
              });
              if (a === "newline") return;
              e.preventDefault();
              act(a);
            }}
          />
          {!dictation.active && !phone && !noteMode && !dock && (
            <kbd
              data-testid="kbd-hint"
              aria-hidden
              className="pointer-events-none shrink-0 rounded-sm border px-1.5 font-mono text-[11px] text-muted-foreground opacity-0 transition-opacity duration-(--motion-fast) group-focus-within/pill:opacity-100 group-hover/pill:opacity-100"
            >
              {formatBinding(bindingForAction("focus-chat-bar"))}
            </kbd>
          )}
          {canAttach && !dictation.active && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                accept={PICKER_ACCEPT}
                data-testid="attachment-picker"
                className="hidden"
                tabIndex={-1}
                onChange={(e) => {
                  (dock ? dock.files : chips)?.add(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                aria-label="Attach images"
                title="Attach images (or drop them here)"
                data-testid="attach-button"
                onClick={() => picker.current?.click()}
                className="relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:before:absolute max-md:before:-inset-2 max-md:before:content-['']"
              >
                <PaperclipIcon className="size-4" />
              </button>
            </>
          )}
          {dock ? (
            <button
              type="button"
              data-testid="chat-bar-send"
              data-mode="answer"
              aria-label="Save answer"
              disabled={
                dock.busy ||
                (((dock.text.trim() === "" && !items.some((c) => c.status === "ready")) || items.some((c) => c.status === "uploading")) && !dictation.active)
              }
              onClick={() => act("send")}
              className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--thread-accent,var(--primary))] px-5 font-medium text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90 disabled:opacity-40 md:min-h-10"
            >
              {dock.busy ? <Loader2Icon data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}Done
            </button>
          ) : noteMode?.action && !(plain && canSend) ? (
            <button
              type="button"
              data-testid="chat-bar-send"
              data-mode="ask"
              aria-label={noteMode.action.ariaLabel}
              disabled={noteMode.action.disabled}
              onClick={noteMode.action.press}
              className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--thread-accent,var(--primary))] px-5 font-medium text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90 disabled:opacity-40 md:min-h-10"
            >
              {noteMode.action.busy ? <Loader2Icon data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}
              {noteMode.action.label}
            </button>
          ) : (
            <button
              type="button"
              data-testid="chat-bar-send"
              data-mode={stopMode ? "stop" : busy ? (steerOn === false ? "queue" : "steer") : "send"}
              data-go={go ? "true" : "false"}
              aria-label={
                dictation.phase === "stopping"
                  ? "Finishing dictation"
                  : stopMode
                    ? "Stop"
                    : busy
                      ? steerOn === false
                        ? "Queue"
                        : "Steer"
                      : cardOpen && canSend
                        ? "Reply instead"
                        : "Send"
              }
              disabled={dictation.phase === "stopping" || (!dictation.active && (held || (!busy && !canSend)))}
              onClick={() => act(dictation.active || canSend ? "send" : busy ? "stop" : "none")}
              className={cn(
                "relative flex size-9 shrink-0 items-center justify-center rounded-full transition-colors duration-(--motion-fast) max-md:before:absolute max-md:before:-inset-1 max-md:before:content-['']",
                go
                  ? "bg-[var(--thread-accent,var(--primary))] text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90"
                  : "bg-accent text-muted-foreground",
              )}
            >
              {dictation.phase === "stopping" ? (
                <Loader2Icon className="size-4 animate-spin" />
              ) : stopMode ? (
                <SquareIcon className="size-4" />
              ) : (
                <ArrowUpIcon className="size-[18px]" />
              )}
            </button>
          )}
        </div>
      </form>
      {triggers.menus}
    </>
  );
  // Docked: the form is the answer field's own composer; the bar keeps only a slim note where it stood.
  if (dock?.slot)
    return (
      <>
        {createPortal(body, dock.slot)}
        <p data-testid="bar-docked-note" className="px-3 py-2 font-ui text-xs text-muted-foreground">
          Answering “{dock.label}” above. Your message here is kept.
        </p>
      </>
    );
  return body;
}
