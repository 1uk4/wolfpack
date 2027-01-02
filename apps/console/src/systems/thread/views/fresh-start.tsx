"use client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PREF_KEYS } from "../../../shared/prefs/keys";
import { randomUuid } from "../../../shared/shell/presence";
import { BusyButton } from "../../../shared/ui/busy-button";
import { Button } from "../../../shared/ui/button";
import { Textarea } from "../../../shared/ui/form";
import { Sheet } from "../../../shared/ui/sheet";
import type { ThreadApi } from "../api";
import { useDraftPort } from "../hooks";
import { createDrafts } from "../model/drafts";
import { freshStartState, type FreshStartState } from "../model/fresh-start/fresh-start";
import type { ViewMessage } from "../model/view-types";

const LIMIT = 9000;

export interface FreshStartButton {
  run: () => Promise<void>;
  asking: boolean;
  why: string | null;
}

interface Draft {
  pressId: string;
  text?: string;
  basis?: string;
  cancelled?: boolean;
}

const failure = (e: unknown) => e as { code?: string; message?: string };

const Alert = ({ children }: { children: ReactNode }): ReactNode => (
  <p role="alert" className="w-full text-sm wrap-anywhere text-destructive">
    {children}
  </p>
);

const Row = ({ children }: { children: ReactNode }): ReactNode => (
  <div data-testid="fresh-start-row" className="relative px-4 py-1">
    {children}
  </div>
);

interface Thread {
  api: ThreadApi;
  id: string;
  wolf: string;
}
type Input = Thread & { home: boolean; messages: readonly ViewMessage[]; busy: boolean; compacting: boolean; asked: boolean };

export function useFreshStart(p: Input): { button: FreshStartButton | undefined; row: ReactNode } {
  const { api, id, wolf, home, messages, busy } = p;
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const fresh = useMemo(() => (home ? freshStartState(messages, busy) : null), [home, messages, busy]);
  if (!home || !api.freshStartPage) return { button: undefined, row: null };
  const run = async () => {
    setAsking(true);
    setRefused(null);
    try {
      await api.freshStartPage!(id, randomUuid());
    } catch (e) {
      setRefused(failure(e).code === "not_found" ? `Update ${wolf} to use Fresh start.` : (failure(e).message ?? "Fresh start failed."));
    } finally {
      setAsking(false);
    }
  };
  let why: string | null = null;
  if (p.asked) why = "Answer or skip the open question first.";
  else if (p.compacting) why = "You can start fresh when compacting has finished.";
  else if (busy) why = `You can start fresh when ${wolf} has finished this turn.`;
  const message = refused ?? (fresh?.state === "broken" ? "The page didn't come out right. Try again." : null);
  return {
    button: { run, asking, why },
    row: (
      <>
        {message && (
          <Row>
            <Alert>{message}</Alert>
          </Row>
        )}
        {fresh?.state === "ready" && <HandoffPage key={`${id}:${fresh.pressId}`} api={api} id={id} wolf={wolf} ready={fresh} />}
      </>
    ),
  };
}

function HandoffPage({ api, id, wolf, ready }: Thread & { ready: Extract<FreshStartState, { state: "ready" }> }): ReactNode {
  const { pressId, page, movedOn, notes } = ready;
  const port = useDraftPort(PREF_KEYS.freshStartDrafts);
  const drafts = useMemo(() => createDrafts(port), [port]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<"starting" | "started" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void drafts.load(id).then((raw) => {
      const kept = raw ? (JSON.parse(raw) as Draft) : null;
      if (live) setDraft((now) => (kept?.pressId === pressId ? kept : (now ?? { pressId })));
    });
    const flush = () => void drafts.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      live = false;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [drafts, id, pressId]);
  if (!draft || draft.cancelled || sent === "started") return null;
  const text = draft.text ?? page;

  const change = (next: Draft) => {
    setDraft(next);
    drafts.set(id, JSON.stringify(next));
  };
  const close = () => {
    setOpen(false);
    void drafts.flush();
  };
  const start = async () => {
    setSent("starting");
    setError(null);
    try {
      await api.freshStart!(id, { handoff: text, requestId: `fresh-${pressId}` });
      drafts.set(id, "");
      setSent("started");
    } catch (e) {
      const { code, message } = failure(e);
      const silent = !code || ["timeout", "machine_timeout", "unavailable"].includes(code);
      setError(
        silent
          ? `No answer yet; ${wolf} may still be working on it. Your page is kept. You can press Start again; it won't clear twice.`
          : `${message} Your page is kept.`,
      );
      setSent(null);
    }
  };
  const starting = sent === "starting";
  const long = text.length > LIMIT;
  const footer = (
    <>
      {movedOn && <p className="w-full text-sm">The chat has gone on since this page was written. Newer messages are not on it.</p>}
      {draft.basis !== undefined && draft.basis !== page && (
        <p className="w-full text-sm">{wolf} wrote the page again after your edits. This is your version, without the changes.</p>
      )}
      {long && <Alert>Too long. Shorten it to 9,000 characters to start.</Alert>}
      {error && <Alert>{error}</Alert>}
      <Button
        variant="outline"
        disabled={starting}
        onClick={() => {
          change({ pressId, cancelled: true });
          close();
        }}
      >
        Cancel
      </Button>
      <BusyButton busy={starting} disabled={long || !text.trim()} onClick={() => void start()}>
        {starting ? "Starting…" : "Start"}
      </BusyButton>
    </>
  );
  return (
    <Row>
      <div className="flex items-center justify-between gap-2 rounded-md border bg-popover px-3 py-1 text-sm">
        Handoff page ready
        <Button size="sm" onClick={() => setOpen(true)}>
          Open page
        </Button>
      </div>
      <Sheet open={open} onClose={close} title="Handoff page" footer={footer}>
        <p className="pt-3 pb-2 text-sm text-muted-foreground">{wolf} goes on with only this page. The chat stays here.</p>
        <Textarea
          aria-label="Handoff page"
          className="h-vp-45"
          value={text}
          onChange={(e) => change({ pressId, text: e.target.value, basis: draft.basis ?? page })}
        />
        <p className="text-xs text-muted-foreground">{text.length.toLocaleString("en-US")} of 9,000 characters</p>
        <p className="pt-3 text-sm">Running helpers and their open questions are added when you press Start.</p>
        {!notes && <p className="pt-2 text-sm">No notes on finished subjects were written.</p>}
      </Sheet>
    </Row>
  );
}
