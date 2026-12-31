"use client";
// The one prompt reader: a wide sheet with a readable column (~70ch), the proportional font by default (mono toggle), an outline of the parts, search and
// copy. Edit swaps the column for a full-width editor; Save, Reset to default and Cancel sit in one toolbar row, with a diff against the text it opened with.
// Used by How it works (its prompt drawer) and by the Prompts list, so a prompt reads the same everywhere. Saves go through the existing prompt mutations.
import { tokenCount } from "../../systems/settings/model/context-stack";
import type { PromptView } from "@wolfpack/protocol";
import { Copy, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useWritesEnabled } from "../app/app";
import { lineDiff } from "./line-diff";
import { Button } from "./page";
import { estimateTokens, orderParts } from "./prompt-text";

export const tk = (n: number): string => `≈${tokenCount(n)}`;

/** The modal around a reader: a centred card on desktop (Esc and a click on the backdrop close it), full screen on the phone. */
export function PromptSheet({ title, label, onClose, children }: { title: string; label: string; onClose(): void; children: ReactNode }): ReactNode {
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-45 grid place-items-center bg-black/40 md:p-4" data-safe-backdrop="" role="dialog" aria-modal="true" aria-label={label}>
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 cursor-default" />
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-card pb-safe shadow-xl md:h-auto md:max-h-[85vh] md:w-[min(900px,92vw)] md:rounded-xl md:border md:border-border">
        <header className="box-content flex h-[54px] shrink-0 items-center gap-2 border-b border-border pt-safe pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent">
            <X className="size-5" />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** The line under a prompt's title: what it is, its size and whether it was edited. Never a file path or id. */
export function promptMeta(p: PromptView): string {
  return [
    p.shape === "fragment"
      ? `Fragment of ${p.partOf ?? "another prompt"}${p.position ? `, ${p.position}` : ""}`
      : p.shape === "complete"
        ? "Complete prompt"
        : p.group,
    `${tk(estimateTokens(p.text))} tokens`,
    p.source === "override" ? "edited" : "built in",
  ]
    .filter(Boolean)
    .join(" · ");
}

const FAIL = "Couldn't save. Reopen the prompt and try again.";

/** `onSave` / `onReset` are the caller's existing save path (it holds the wolf name and the etag); they reject on failure. */
export function PromptReader({
  p,
  canEdit,
  onSave,
  onReset,
}: {
  p: PromptView;
  canEdit: boolean;
  onSave(text: string): Promise<unknown>;
  onReset(): Promise<unknown>;
}): ReactNode {
  const writes = useWritesEnabled();
  const [find, setFind] = useState("");
  const [mono, setMono] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.text);
  const [msg, setMsg] = useState<string | null>(null);
  const parts = orderParts(p.parts);
  const sections = parts.length > 0 ? parts.map((x) => ({ title: x.kind, text: p.text.slice(x.start, x.end) })) : [{ title: "body", text: p.text }];
  const needle = find.trim().toLowerCase();
  const hits = needle ? p.text.toLowerCase().split(needle).length - 1 : 0;
  const mark = (t: string): ReactNode => {
    if (!needle) return t;
    const out: ReactNode[] = [];
    let at = 0,
      k = 0;
    for (let i = t.toLowerCase().indexOf(needle); i >= 0; i = t.toLowerCase().indexOf(needle, at)) {
      out.push(t.slice(at, i), <mark key={k++}>{t.slice(i, i + needle.length)}</mark>);
      at = i + needle.length;
    }
    out.push(t.slice(at));
    return out;
  };
  const diff = useMemo(
    () => (editing ? lineDiff(p.defaultText ?? p.text, draft).filter((l) => l.kind !== "same") : []),
    [editing, p.defaultText, p.text, draft],
  );
  const notes = p.placeholderNotes ?? {};
  const names = [...new Set([...(p.placeholders ?? []), ...Object.keys(notes)])];
  const run = async (job: () => Promise<unknown>): Promise<void> => {
    setMsg(null);
    try {
      await job();
      setEditing(false);
    } catch {
      setMsg(FAIL);
    }
  };
  const area = useRef<HTMLTextAreaElement>(null);
  const font = mono ? "font-mono text-[13px]" : "font-sans text-[15px]";
  const meta = promptMeta(p);
  return (
    <div className="flex flex-1 flex-col gap-4 p-4 text-sm" data-testid="prompt-view">
      <div className="w-full" style={{ maxWidth: "70ch" }}>
        <div className="text-base font-medium">{p.label}</div>
        <div className="mt-1 text-xs text-muted-foreground">{meta}</div>
        {p.sentWhen ? <p className="mt-2">Sent: {p.sentWhen}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <Button label={`Save ${p.label}`} disabled={!writes || draft === p.text} onClick={() => void run(() => onSave(draft))}>
              Save
            </Button>
            {p.source === "override" ? (
              <Button disabled={!writes} onClick={() => void run(() => onReset())}>
                Reset to default
              </Button>
            ) : null}
            <Button
              onClick={() => {
                setEditing(false);
                setMsg(null);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <input
              type="search"
              aria-label="Search in prompt"
              placeholder="Search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-transparent px-2.5 md:min-h-8"
            />
            {needle ? <span className="text-xs text-muted-foreground">{hits} found</span> : null}
            <button
              type="button"
              aria-label="Copy prompt"
              onClick={() => void navigator.clipboard?.writeText(p.text)}
              className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent md:size-8"
            >
              <Copy className="size-4" />
            </button>
            <Button label="Monospace font" onClick={() => setMono(!mono)}>
              {mono ? "Proportional" : "Mono"}
            </Button>
            {canEdit ? (
              <Button
                disabled={!writes}
                onClick={() => {
                  setDraft(p.text);
                  setEditing(true);
                }}
              >
                Edit
              </Button>
            ) : null}
          </>
        )}
      </div>
      {msg ? (
        <p role="alert" className="text-destructive">
          {msg}
        </p>
      ) : null}
      {editing ? (
        <div className="flex flex-1 flex-col gap-3">
          <textarea
            ref={area}
            aria-label={`${p.label} text`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onInput={(e) => setDraft(e.currentTarget.value)}
            className={`min-h-[40vh] w-full flex-1 resize-y rounded-md border border-border bg-transparent p-3 leading-relaxed ${mono ? "font-mono text-[13px]" : "font-sans text-[15px]"}`}
          />
          <div>
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {p.defaultText !== undefined ? "Changes from the built-in default" : "Changes from the saved text"}
            </div>
            {diff.length === 0 ? (
              <p className="text-xs text-muted-foreground">No changes yet.</p>
            ) : (
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-accent p-3 font-mono text-xs">
                {diff.map((l, i) => (
                  <div key={i} className={l.kind === "add" ? "text-status-online" : "text-destructive"}>
                    {l.kind === "add" ? "+ " : "- "}
                    {l.text}
                  </div>
                ))}
              </pre>
            )}
          </div>
        </div>
      ) : (
        <div className="flex gap-6">
          {sections.length > 1 ? (
            <nav aria-label="Outline" className="sticky top-0 hidden h-fit w-36 shrink-0 flex-col gap-1 md:flex">
              {sections.map((s, i) => (
                <a
                  key={i}
                  href={`#prompt-part-${i}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(`prompt-part-${i}`)?.scrollIntoView?.({ block: "start" });
                  }}
                  className="rounded-md px-2 py-1 text-xs capitalize hover:bg-accent"
                >
                  {s.title}
                </a>
              ))}
            </nav>
          ) : null}
          <div className={`flex min-w-0 flex-1 flex-col gap-4 leading-relaxed ${font}`} style={{ maxWidth: "70ch" }}>
            {sections.length > 1 ? (
              <nav aria-label="Outline (phone)" className="flex flex-wrap gap-1 md:hidden">
                {sections.map((s, i) => (
                  <a
                    key={i}
                    href={`#prompt-part-${i}`}
                    onClick={(e) => {
                      e.preventDefault();
                      document.getElementById(`prompt-part-${i}`)?.scrollIntoView?.({ block: "start" });
                    }}
                    className="inline-flex min-h-11 items-center rounded-md bg-accent px-3 text-xs capitalize"
                  >
                    {s.title}
                  </a>
                ))}
              </nav>
            ) : null}
            {sections.map((s, i) => (
              <section key={i} id={`prompt-part-${i}`}>
                {sections.length > 1 ? <div className="mb-1 font-sans text-xs font-medium uppercase tracking-wide text-muted-foreground">{s.title}</div> : null}
                <div className="whitespace-pre-wrap break-words">{mark(s.text)}</div>
              </section>
            ))}
            {p.contract ? (
              <section>
                <div className="mb-1 font-sans text-xs font-medium uppercase tracking-wide text-muted-foreground">Output contract</div>
                <pre className="whitespace-pre-wrap break-words rounded-md bg-accent p-3 font-mono text-xs">{p.contract}</pre>
              </section>
            ) : null}
            {names.length > 0 ? (
              <section>
                <div className="mb-1 font-sans text-xs font-medium uppercase tracking-wide text-muted-foreground">Inputs</div>
                <table className="w-full text-left font-sans text-xs">
                  <tbody>
                    {names.map((n) => (
                      <tr key={n} className="border-t border-border">
                        <td className="py-1.5 pr-3 font-mono">{`{{${n}}}`}</td>
                        <td className="py-1.5 text-muted-foreground">{notes[n] ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
