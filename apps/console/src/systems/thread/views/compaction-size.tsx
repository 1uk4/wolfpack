"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import type { ThreadContext } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { useSaveWolfSettings, useWolfSettingsView } from "../../../shared/query/frame-hooks";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { Input } from "../../../shared/ui/form";

const button = "inline-flex min-h-11 items-center rounded-md px-2 text-xs hover:bg-muted disabled:opacity-50";

export function CompactionSize({ wolf, context, onSaved }: { wolf: string; context: ThreadContext; onSaved: () => Promise<unknown> }): ReactNode {
  const writes = useWritesEnabled();
  const settings = useWolfSettingsView(wolf);
  const save = useSaveWolfSettings();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { startAt, minStartAt, maxStartAt, tokens } = context;

  if (!context.window) return null;
  if (startAt === undefined) return <span className="text-xs text-muted-foreground">Automatic compaction is off.</span>;

  const editable = writes && !settings.error && settings.data?.editable.includes("compaction.startAt") === true;
  const range = minStartAt !== undefined && maxStartAt !== undefined ? { min: Math.ceil(minStartAt / 1000), max: Math.floor(maxStartAt / 1000) } : null;
  const saved = (settings.data?.config.compaction as { startAt?: number } | undefined)?.startAt;
  const value = draft ?? String(Math.floor((saved ?? startAt) / 1000));
  const size = Number(value);
  const valid = range !== null && Number.isInteger(size) && size >= range.min && size <= range.max;

  const close = () => {
    setEditing(false);
    setDraft(null);
    setFailure(null);
  };
  const write = async (next: number | null) => {
    if (!settings.data) return;
    setFailure(null);
    const r = await save.run({ name: wolf, etag: settings.data.etag, set: { "compaction.startAt": next } });
    if (r.ok) close();
    else if (r.error.code === "precondition_failed" || r.error.code === "conflict") {
      setDraft(null);
      setFailure("The settings changed elsewhere and were reloaded. Check the value and save again.");
    } else {
      setFailure(r.error.message);
      return;
    }
    await onSaved();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) void write(size * 1000);
  };

  return (
    <>
      <span className="text-xs text-muted-foreground">Compacts at {formatTokens(startAt)}</span>
      {editable && range && !editing && (
        <button type="button" aria-label="Edit the compaction size" onClick={() => setEditing(true)} className={button}>
          Edit
        </button>
      )}
      {editable && range && editing && (
        <form noValidate onSubmit={submit} aria-label="Compaction size" className="order-last flex w-full flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Input
              type="number"
              inputMode="numeric"
              aria-label="Compaction size in thousands of tokens"
              aria-invalid={!valid}
              min={range.min}
              max={range.max}
              value={value}
              onChange={(e) => setDraft(e.target.value)}
              className="min-h-11 w-24"
            />
            <span>k tokens</span>
            <button type="submit" disabled={!valid || save.busy} className={button}>
              Save
            </button>
            <button type="button" onClick={close} className={button}>
              Cancel
            </button>
            <button type="button" disabled={save.busy} onClick={() => void write(null)} className={button}>
              Use default
            </button>
          </div>
          <p className={valid ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
            From {range.min}k to {range.max}k on this thread's model.
          </p>
          <p className="text-xs text-muted-foreground">
            Applies to all of {wolf}'s threads.{valid && size * 1000 < tokens ? " This thread will compact soon." : ""}
          </p>
        </form>
      )}
      {failure && (
        <p role="alert" className="order-last w-full text-xs text-destructive">
          {failure}
        </p>
      )}
    </>
  );
}
