"use client";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ThreadContext } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { useSaveWolfSettings, useWolfSettingsView } from "../../../shared/query/frame-hooks";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { Input } from "../../../shared/ui/form";

const button = "inline-flex min-h-11 items-center rounded-md px-2 text-xs hover:bg-muted disabled:opacity-50";

export function CompactionSize({ wolf, context }: { wolf: string; context: ThreadContext }): ReactNode {
  const writes = useWritesEnabled();
  const settings = useWolfSettingsView(wolf);
  const save = useSaveWolfSettings();
  const [base, setBase] = useState<{ etag: string; size: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const rangeId = useId();
  const form = useRef<HTMLFormElement>(null);
  const { startAt, minStartAt, maxStartAt, tokens } = context;

  const saved = (settings.data?.config.compaction as { startAt?: number } | undefined)?.startAt;
  const etag = settings.data?.etag;
  const shown = saved ?? startAt;
  const current = etag !== undefined && shown !== undefined ? { etag, size: shown } : null;

  useEffect(() => {
    if (editing && !base && etag !== undefined && shown !== undefined && !settings.isFetching) setBase({ etag, size: shown });
  }, [editing, base, etag, shown, settings.isFetching]);
  useEffect(() => {
    if (editing) input.current?.focus();
    else if (refocus.current) {
      refocus.current = false;
      edit.current?.focus();
    }
  }, [editing]);

  const close = () => {
    refocus.current = true;
    setEditing(false);
    setDraft(null);
    setFailure(null);
  };
  useEffect(() => {
    const node = form.current;
    if (!node) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    node.addEventListener("keydown", escape);
    return () => node.removeEventListener("keydown", escape);
  });

  if (!context.window) return null;
  if (startAt === undefined) return <span className="text-xs text-muted-foreground">Automatic compaction is off.</span>;

  const editable = writes && !settings.error && settings.data?.editable.includes("compaction.startAt") === true;
  const bounds =
    minStartAt !== undefined && maxStartAt !== undefined ? { min: Math.max(1, Math.ceil(minStartAt / 1000)), max: Math.floor(maxStartAt / 1000) } : null;
  const range = bounds && bounds.max >= bounds.min ? bounds : null;
  const value = draft ?? (base ? String(Math.floor(base.size / 1000)) : "");
  const size = Number(value);
  const valid = range !== null && Number.isInteger(size) && size >= range.min && size <= range.max;
  const flagged = draft !== null && !valid;

  const open = () => {
    setBase(current);
    setEditing(true);
  };
  const write = async (next: number | null, etag: string) => {
    setFailure(null);
    const r = await save.run({ name: wolf, etag, set: { "compaction.startAt": next } });
    if (r.ok) close();
    else if (r.error.code === "precondition_failed" || r.error.code === "conflict") {
      setBase(null);
      setDraft(null);
      setFailure("The settings changed elsewhere and were reloaded. Check the value and save again.");
    } else setFailure(r.error.message);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid && base) void write(size * 1000, base.etag);
  };
  const defaultButton = (etag: string | undefined) => (
    <button type="button" disabled={save.busy || !etag} onClick={() => void write(null, etag!)} className={button}>
      Use default
    </button>
  );

  return (
    <>
      <span className="text-xs text-muted-foreground">
        {saved !== undefined && maxStartAt !== undefined && saved > maxStartAt
          ? `Set to ${formatTokens(saved)}; this model compacts at ${formatTokens(maxStartAt)}.`
          : `Compacts at ${formatTokens(startAt)}`}
      </span>
      {editable && bounds && !range && (
        <>
          <span className="text-xs text-muted-foreground">This model's window is too small to set a size.</span>
          {saved !== undefined && defaultButton(current?.etag)}
        </>
      )}
      {editable && range && !editing && (
        <button ref={edit} type="button" aria-label="Edit the compaction size" onClick={open} className={button}>
          Edit
        </button>
      )}
      {editable && range && editing && (
        <form ref={form} noValidate onSubmit={submit} aria-label="Compaction size" className="flex w-full flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Input
              ref={input}
              type="number"
              inputMode="numeric"
              aria-label="Compaction size in thousands of tokens"
              aria-describedby={rangeId}
              aria-invalid={flagged}
              min={range.min}
              max={range.max}
              value={value}
              onChange={(e) => setDraft(e.target.value)}
              className="min-h-11 w-24"
            />
            <span>k tokens</span>
            <button type="submit" disabled={!valid || !base || save.busy} className={button}>
              Save
            </button>
            <button type="button" onClick={close} className={button}>
              Cancel
            </button>
            {defaultButton(base?.etag)}
          </div>
          <p id={rangeId} className={flagged ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            From {range.min}k to {range.max}k on this thread's model.
          </p>
          <p className="text-xs text-muted-foreground">
            Applies to all of {wolf}'s threads.{valid && size * 1000 < tokens ? " This thread will compact on its next turn." : ""}
          </p>
        </form>
      )}
      {failure && (
        <p role="alert" className="w-full text-xs text-destructive">
          {failure}
        </p>
      )}
    </>
  );
}
