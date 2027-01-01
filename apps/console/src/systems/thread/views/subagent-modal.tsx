"use client";
import { LoadingState } from "../../../shared/ui/states";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Bot, SquareIcon } from "lucide-react";
import type { SubagentState, SubagentSummary } from "@wolfpack/protocol";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { hashRoute } from "../../../shared/manifest";
import type { ThreadApi } from "../api";
import { useThreadSession } from "../model/session";
import { runOpen, toolEntryOf } from "../model/tool-rows";
import { childTimes, stateLabel } from "../model/children";
import { messageHint, sendMessage } from "../model/strip-rows";
import { useSubagentChildren } from "../model/use-subagent-children";
import { OpenerContext, type SubagentOpener } from "../model/subagent-opener";
import { messageSenders, SPEAKER } from "../model/ledger";
import { LedgerPane, PaneSwitch, type SubagentPane } from "./ledger-pane";
import type { LedgerEntry } from "@wolfpack/protocol";
import { OverlayHeader, OverlayShell } from "./overlay-shell";
import { ToolGroup, ToolRow } from "./tool-row";
import { richArtifact } from "./tool-views";
import { Transcript, type ToolRenderItem } from "./transcript";

/** The child's transcript, read only: the same transcript the thread page draws, with no composer. */
function ChildTranscript({ api, id, entries }: { api: ThreadApi; id: string; entries: readonly LedgerEntry[] | null }): ReactNode {
  const { session, snapshot, retry } = useThreadSession(api, id, undefined, 0); // read-only: show the detail at once, a snapshot replaces it
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const setRowOpen = useCallback((key: string, o: boolean) => setOpen((s) => (s[key] === o ? s : { ...s, [key]: o })), []);
  const senders = useMemo(() => messageSenders(snapshot.messages, entries), [snapshot.messages, entries]);
  const renderTool = useCallback(
    (m: { id: string }, item: ToolRenderItem): ReactNode => {
      const tool = (t: { key: string; part: Parameters<typeof toolEntryOf>[0] }) => {
        const key = `${m.id}:${t.key}`;
        return (
          <ToolRow
            key={key}
            threadId={id}
            entry={toolEntryOf(t.part)}
            open={runOpen(open, key)}
            onOpenChange={(o) => setRowOpen(key, o)}
            artifact={richArtifact(t.part)}
          />
        );
      };
      if (item.kind === "tool") return tool(item);
      const key = `${m.id}:${item.key}`;
      return (
        <ToolGroup key={key} entries={item.entries} open={runOpen(open, key, `${m.id}:${item.items[0]!.key}`)} onOpenChange={(o) => setRowOpen(key, o)}>
          {item.items.map(tool)}
        </ToolGroup>
      );
    },
    [open, id, setRowOpen],
  );
  if (snapshot.thread === null) {
    return snapshot.loadError ? (
      <p role="alert" className="p-4 text-sm text-muted-foreground">
        Could not load this sub-agent.{" "}
        <button type="button" onClick={retry} className="min-h-11 underline">
          Retry
        </button>
      </p>
    ) : (
      <LoadingState label="Loading…" />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="subagent-transcript">
      <Transcript
        userBlock={(m) => {
          const w = senders.get(m.id);
          const sp = w ? (SPEAKER[w] ?? SPEAKER.system) : undefined;
          return sp ? { label: sp.label, className: `${sp.bar} ${sp.tint}` } : undefined;
        }}
        messages={snapshot.messages}
        hasMore={snapshot.hasMore}
        loadingEarlier={snapshot.loadingEarlier}
        earlierCount={snapshot.earlierCount}
        loadEarlier={() => session.loadEarlier()}
        renderTool={renderTool}
      />
    </div>
  );
}

const STATE_CLASS: Record<SubagentState, string> = {
  queued: "text-muted-foreground",
  running: "text-status-online",
  waiting: "text-status-attention",
  done: "text-foreground",
  failed: "text-destructive",
  stopped: "text-muted-foreground",
};

/** The message field under the transcript: steers a running child, resumes a finished one; Stop while it runs and the field is empty. */
function MessageField({ api, child, onSent }: { api: ThreadApi; child: SubagentSummary; onSent: () => void }): ReactNode {
  const hint = messageHint(child.state);
  const [text, setText] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const sending = useRef(false);
  const stopMode = (child.state === "running" || child.state === "queued") && !text.trim();
  const send = async () => {
    const t = text.trim();
    if (!t || sending.current) return;
    sending.current = true;
    setSendError(null);
    try {
      await sendMessage((whenBusy) => api.submit(child.id, { input: t, whenBusy }), hint.mode);
      setText("");
      onSent();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send the message.");
    } finally {
      sending.current = false;
    }
  };
  const stop = () => {
    setSendError(null);
    api.abort(child.id).catch((err) => setSendError(err instanceof Error ? err.message : "Could not stop the subagent."));
  };
  return (
    <div className="flex flex-col gap-1 border-t border-border px-3 py-2 text-xs" data-testid="subagent-message">
      <div data-testid="subagent-hint" data-mode={hint.mode} className="text-muted-foreground">
        {hint.text}
      </div>
      {sendError && (
        <div data-testid="subagent-send-error" role="alert" className="text-destructive">
          {sendError}
        </div>
      )}
      <textarea
        data-testid="subagent-input"
        aria-label="Message subagent"
        className="min-h-14 w-full resize-none rounded border border-border bg-background p-1.5"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {stopMode ? (
        <button
          type="button"
          data-testid="subagent-stop"
          aria-label="Stop subagent"
          className="flex min-h-11 min-w-[4.5rem] items-center justify-center gap-1 self-end rounded border border-border px-2 hover:bg-accent"
          onClick={stop}
        >
          <SquareIcon className="size-3" aria-hidden="true" fill="currentColor" />
          Stop
        </button>
      ) : (
        <button
          type="button"
          data-testid="subagent-send"
          aria-label={hint.mode === "steer" ? "Steer subagent" : "Resume subagent"}
          disabled={!text.trim()}
          className="flex min-h-11 min-w-[4.5rem] items-center justify-center self-end rounded border border-border px-2 hover:bg-accent disabled:opacity-50"
          onClick={() => void send()}
        >
          {hint.mode === "steer" ? "Steer" : "Resume"}
        </button>
      )}
    </div>
  );
}

/** The header's facts line: agent, state, elapsed (turn first after a resume), tokens and the task link. */
function ChildMeta({ child, now, onLeave }: { child: SubagentSummary; now: number; onLeave: () => void }): ReactNode {
  const t = childTimes(child, now);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground" data-testid="subagent-meta">
      {child.agent && <span data-testid="subagent-agent">{child.agent}</span>}
      {child.state && (
        <span data-testid="subagent-state" data-state={child.state} className={`rounded-full border border-border px-1.5 ${STATE_CLASS[child.state]}`}>
          {stateLabel(child)}
        </span>
      )}
      {t && <span data-testid="subagent-elapsed">{t.turn ? `turn ${t.turn} · total ${t.total}` : t.total}</span>}
      {child.tokens !== undefined && <span data-testid="subagent-tokens">{formatTokens(child.tokens)} tokens</span>}
      {child.taskId && (
        <a
          data-testid="subagent-task"
          href={hashRoute("/work", { id: child.taskId })}
          onClick={(e) => {
            e.preventDefault();
            onLeave();
            window.location.hash = hashRoute("/work", { id: child.taskId! });
          }}
          className="inline-flex min-h-11 items-center underline underline-offset-2"
        >
          {child.taskId}
        </a>
      )}
    </div>
  );
}

/**
 * One child in the overlay shell: header (title, facts, task link, close), then the columns. `panes` is where a Ledger pane
 * is the ledger column; the transcript column is always there.
 */
export function SubagentModal({ api, child, onClose }: { api: ThreadApi; child: SubagentSummary; onClose: () => void }): ReactNode {
  const titleId = useId();
  const read = useMemo(() => (api.listChildren && child.parentThreadId ? (id: string) => api.listChildren!(id) : undefined), [api, child.parentThreadId]);
  const { children: siblings } = useSubagentChildren(read, child.parentThreadId ?? "");
  const live = siblings.find((c) => c.id === child.id) ?? child; // the list moves on by event; the opened summary is the fallback
  const [entries, setEntries] = useState<LedgerEntry[] | null>([]);
  const [pane, setPane] = useState<SubagentPane>("transcript");
  const loadLedger = useCallback(() => {
    if (!api.getLedger) return setEntries(null);
    api.getLedger(child.id).then(setEntries, () => {
      /* the next state change reads it again */
    });
  }, [api, child.id]);
  useEffect(loadLedger, [loadLedger, live.state]); // a state change is a hand-off (result, error, stop, resume)
  const [now, setNow] = useState(() => Date.now());
  const running = live.state === "running";
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  return (
    <OverlayShell
      labelledBy={titleId}
      testId="subagent-modal"
      closeTestId="subagent-modal-close"
      onClose={onClose}
      header={(close) => (
        <OverlayHeader className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 pl-4" data-testid="subagent-header">
          {/* pl-4: OverlayHeader pulls itself to the window edge (-ml-4, for the traffic-light gutter); this lines the text up with the body. */}
          <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden data-testid="subagent-title-icon" />
          <h2 id={titleId} className="min-w-0 shrink truncate text-base font-medium max-md:flex-1" title={live.title} data-testid="subagent-title">
            {live.title ?? live.agent ?? "Subagent"}
          </h2>
          <div className="min-w-0 flex-1 max-md:order-last max-md:basis-full">
            <ChildMeta child={live} now={now} onLeave={onClose} />
          </div>
          {close}
          <PaneSwitch value={pane} onChange={setPane} />
        </OverlayHeader>
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border min-[900px]:flex-row" data-testid="subagent-columns">
        <LedgerPane entries={entries} shown={pane === "ledger"} />
        <section
          id="subagent-pane-transcript"
          role="tabpanel"
          aria-labelledby="subagent-tab-transcript"
          className={`${pane === "transcript" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col min-[900px]:flex`}
          data-testid="subagent-transcript-column"
          aria-label="transcript"
        >
          {/* The transcript scrolls itself (Conversation); this only hands it the column's full height. */}
          <div className="flex min-h-0 flex-1 flex-col px-3 py-2">
            <ChildTranscript api={api} id={child.id} entries={entries} />
          </div>
          <MessageField api={api} child={live} onSent={loadLedger} />
        </section>
      </div>
    </OverlayShell>
  );
}

/** Supplies the opener to the strip, the bar's badges and delivery cards, and draws the one modal. */
export function SubagentModalProvider({
  api,
  children,
}: {
  /** null until the shell knows its thread api: the opener is live, the modal waits. */ api: ThreadApi | null;
  children: ReactNode;
}): ReactNode {
  const [child, setChild] = useState<SubagentSummary | null>(null);
  const close = useCallback(() => setChild(null), []);
  const value = useMemo<SubagentOpener>(() => ({ openSubagent: setChild, closeSubagent: close }), [close]);
  return (
    <OpenerContext.Provider value={value}>
      {children}
      {child && api && <SubagentModal api={api} child={child} onClose={close} />}
    </OpenerContext.Provider>
  );
}
