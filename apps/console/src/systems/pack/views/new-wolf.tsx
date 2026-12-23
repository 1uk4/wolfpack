"use client";
import { useState, type ReactNode } from "react";
import { useServiceQuery } from "../../../shared/query/hooks";
import { useRuntime, useWritesEnabled } from "../../../shared/app/app";
import { queries as frameQueries } from "../../../shared/query/frame-service";
import { hashRoute } from "../../../shared/manifest";
import { Button } from "../../../shared/ui/button";
import { useMachines, useWorkspaces } from "../hooks";
import { defaultModelId, mapNewWolfError, useCreateWolf, validateNewWolf, type NewWolfErrors } from "../new-wolf";

const input = "min-h-11 w-full rounded-lg border border-border bg-card px-2 text-sm text-foreground";

/** Settings > Wolves: create a wolf on a machine. The machine's workerd starts it; it answers once an Anthropic key is set there. */
export function NewWolfForm(): ReactNode {
  const writes = useWritesEnabled();
  const machines = useMachines().data?.machines ?? [];
  const domains = useWorkspaces().data ?? [];
  const models = useServiceQuery(frameQueries.models(useRuntime().client.api)).data ?? [];
  const anthropic = models.filter((m) => m.provider === "anthropic");
  const create = useCreateWolf();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [machine, setMachine] = useState("");
  const [domain, setDomain] = useState("");
  const [model, setModel] = useState("");
  const [errors, setErrors] = useState<NewWolfErrors>({});
  const [general, setGeneral] = useState("");
  const [done, setDone] = useState<{ name: string; machine: string } | null>(null);
  const sorted = [...machines].sort((a, b) => Number(b.link === "online") - Number(a.link === "online"));
  const modelValue = model || defaultModelId(models);
  const field = (k: keyof NewWolfErrors): ReactNode =>
    errors[k] ? (
      <p role="alert" className="mt-1 text-xs text-destructive">
        {errors[k]}
      </p>
    ) : null;

  async function submit(): Promise<void> {
    setGeneral("");
    setDone(null);
    const v = { name: name.trim(), machine, domain, model: modelValue };
    const bad = validateNewWolf(v);
    setErrors(bad);
    if (Object.keys(bad).length) return;
    const r = await create.run(v);
    if (r.ok) {
      setDone({ name: v.name, machine });
      setName("");
      return;
    }
    const m = mapNewWolfError(r.error);
    if (m.field) setErrors({ [m.field]: m.message });
    else setGeneral(m.message);
  }

  if (!open)
    return (
      <div className="mb-5">
        <Button variant="secondary" onClick={() => setOpen(true)} disabled={!writes}>
          New wolf
        </Button>
        {done ? <DoneNote {...done} /> : null}
      </div>
    );
  return (
    <form
      className="mb-5 grid gap-3 rounded-xl border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="text-sm font-medium">New wolf</h3>
      <label className="text-sm">
        Name
        <input aria-label="Name" className={input} value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="none" />
        {field("name")}
      </label>
      <label className="text-sm">
        Machine
        <select aria-label="Machine" className={input} value={machine} onChange={(e) => setMachine(e.target.value)}>
          <option value="">Choose…</option>
          {sorted.map((m) => (
            <option key={m.id} value={m.id} disabled={m.link !== "online"}>
              {m.id}
              {m.link !== "online" ? " (offline)" : ""}
            </option>
          ))}
        </select>
        {field("machine")}
      </label>
      <label className="text-sm">
        Domain
        <select aria-label="Domain" className={input} value={domain} onChange={(e) => setDomain(e.target.value)}>
          <option value="">Choose…</option>
          {domains.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label ?? d.name}
            </option>
          ))}
        </select>
        {field("domain")}
      </label>
      <label className="text-sm">
        Model
        {anthropic.length === 0 ? (
          <p role="alert" className="mt-1 text-xs text-destructive">
            Couldn't load models
          </p>
        ) : (
          <select aria-label="Model" className={input} value={modelValue} onChange={(e) => setModel(e.target.value)}>
            {anthropic.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
        {field("model")}
      </label>
      {general ? (
        <p role="alert" className="text-sm text-destructive">
          {general}
        </p>
      ) : null}
      {done ? <DoneNote {...done} /> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="default" disabled={create.busy || !writes}>
          {create.busy ? "Creating…" : "Create wolf"}
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            setOpen(false);
            setErrors({});
            setGeneral("");
          }}
        >
          Close
        </Button>
      </div>
    </form>
  );
}

export function DoneNote({ name, machine }: { name: string; machine: string }): ReactNode {
  return (
    <p role="status" className="mt-2 text-sm">
      {name} is starting on {machine}. It replies once an Anthropic key is set for that machine in{" "}
      <a className="underline" href={hashRoute("/settings", { tab: "pack", section: "keys", machine })}>
        Keys
      </a>
      .
    </p>
  );
}
