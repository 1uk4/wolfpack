"use client";
// One provider's key card (work-wolfpack-HCuz3CM): status, the key field, what the key is used for and, on a hub, which machines get it.
// Presentational: the parent owns the data and the sends. The key lives in the field only until a save succeeds, then the field is cleared.
import { useEffect, useState, type ReactNode } from "react";
import { checkKeyShape, type Capability } from "@wolfpack/client/browser";
import { Button } from "../../../shared/ui/page";
import { ProviderLogo } from "../../../shared/provider-logo";

const USE_LABEL: Record<Capability, string> = {
  chat: "Chat",
  dictation: "Dictation",
  memory: "Memory",
};

export interface CardProvider {
  id: string;
  name: string;
  slot: string;
  keyUrl: string;
  capabilities: readonly Capability[];
}
export type CardState = { kind: "idle" } | { kind: "checking" } | { kind: "saved" } | { kind: "rejected"; reason: string };
export interface CardMachine {
  id: string;
  name: string;
  checked: boolean;
  /** The machine the page link names: marked, and scrolled to. */
  focused?: boolean;
  /** Why the machine cannot take the key; it is shown and the box is off. */
  disabledNote?: string | null;
  note?: ReactNode;
}

export function ProviderCard({
  provider,
  set,
  uses,
  onUse,
  state,
  onSave,
  machines,
  onMachine,
  extra,
  canSave = true,
  headingLevel = "b",
}: {
  provider: CardProvider;
  set: boolean;
  /** The uses that are on. */ uses: readonly Capability[];
  onUse: (cap: Capability, on: boolean) => void;
  state: CardState;
  onSave: (key: string) => void;
  /** Absent: a local pack, where the key stays on this computer. */ machines?: CardMachine[];
  onMachine?: (id: string, on: boolean) => void;
  extra?: ReactNode;
  /** False: saving is off (offline, no machine picked). */ canSave?: boolean;
  headingLevel?: "b" | "h1";
}): ReactNode {
  const [value, setValue] = useState("");
  useEffect(() => {
    if (state.kind === "saved") setValue(""); // the key does not linger in the field once it is saved
  }, [state.kind]);
  const shape = value ? checkKeyShape(provider.slot, value) : null;
  const checking = state.kind === "checking";
  const allOff = set && uses.length === 0;
  const badge = !set ? "Not set" : allOff ? "Saved, all uses off" : "Set";
  const id = `key-${provider.slot}`;
  return (
    <div data-testid={`provider-card-${provider.id}`} className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className={headingLevel === "h1" ? "text-lg font-semibold" : "font-semibold"}>
          <span className="inline-flex items-center gap-1.5">
            <ProviderLogo provider={provider.id} />
            {provider.name}
          </span>
        </p>
        <span data-testid={`provider-status-${provider.id}`} className={`rounded-full border border-border px-2 text-xs ${set ? "" : "text-destructive"}`}>
          {badge}
        </span>
      </div>
      <p className="text-muted-foreground">{`Used for ${provider.capabilities.map((c) => USE_LABEL[c].toLowerCase()).join(" and ")}.`}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          aria-label={`${provider.name} key`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 font-mono text-base"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          placeholder={set ? "Paste a new key to replace it" : "Paste the key"}
        />
        <a href={provider.keyUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-primary underline underline-offset-2">
          Get a key ↗
        </a>
        <Button disabled={!canSave || checking || !value || !shape?.ok} onClick={() => onSave(value.trim())}>
          {checking ? "Checking…" : "Save"}
        </Button>
      </div>
      {shape && !shape.ok ? (
        <p data-testid={`provider-shape-${provider.id}`} className="text-destructive">
          {shape.reason}
        </p>
      ) : null}
      {checking ? (
        <p role="status" className="text-muted-foreground">
          {`Checking with ${provider.name}…`}
        </p>
      ) : null}
      {state.kind === "rejected" ? (
        <p role="alert" className="text-destructive">
          {`${provider.name} rejected this key: ${state.reason}. Not saved.`}
        </p>
      ) : null}
      {state.kind === "saved" ? <p role="status">{machines ? "Saved." : "Key saved on this computer."}</p> : null}
      {extra}
      <fieldset className="flex flex-col gap-0.5 border-t border-border pt-2">
        <legend className="float-left w-full pb-0.5 text-xs uppercase tracking-wide text-muted-foreground">Use for</legend>
        {provider.capabilities.map((c) => (
          <label key={c} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-5" checked={uses.includes(c)} onChange={(e) => onUse(c, e.target.checked)} />
            {USE_LABEL[c]}
          </label>
        ))}
      </fieldset>
      {machines ? (
        <fieldset className="flex flex-col gap-0.5 border-t border-border pt-2">
          <legend className="float-left w-full pb-0.5 text-xs uppercase tracking-wide text-muted-foreground">On machines</legend>
          {machines.map((m) => (
            <div
              key={m.id}
              data-testid={`keys-target-${m.id}`}
              {...(m.focused ? { "data-focus-machine": m.id } : {})}
              className={`flex flex-wrap items-center gap-2 ${m.focused ? "rounded-md bg-primary/15 px-1 ring-1 ring-inset ring-primary" : ""}`}
            >
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5"
                  disabled={!!m.disabledNote}
                  checked={m.checked}
                  onChange={(e) => onMachine?.(m.id, e.target.checked)}
                />
                {m.name}
              </label>
              {m.disabledNote ? <span className="text-muted-foreground">{m.disabledNote}</span> : null}
              {m.note}
            </div>
          ))}
        </fieldset>
      ) : (
        <p className="text-muted-foreground">Saved on this computer only</p>
      )}
    </div>
  );
}
