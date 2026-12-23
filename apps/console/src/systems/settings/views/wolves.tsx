"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
// Settings > Wolves: the memory model and the three tier models of one wolf, picked with the shared ModelPicker from the hub's catalog and saved to the pack with its etag.
// A tier saves its provider with the model. The memory model is limited to MEMORY_MODEL_PROVIDERS (the memory runtime runs only those). The hub refuses a model outside the catalog too.
import { useState, type ReactNode } from "react";
import { MEMORY_MODEL_PROVIDERS, type ModelRow } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useModelCatalog } from "../../../shared/query/frame-hooks";
import { ModelPicker, ModelSelectTrigger } from "../../../shared/chat-bar/model-picker";
import { providerLabel, tierLabel, tierPick } from "../../../shared/chat-bar/model-picker-rules";
import { useIsWide } from "../../../shared/ui/use-media";
import { useUpdateWolf, useWolfEntry, useWolfNames } from "../hooks";
import { OfflineNote, SectionTitle, SelectBox, SettingsRow, useRowSaves } from "./controls";

const TIERS = ["main", "smart", "fast"] as const;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function WolvesSection(): ReactNode {
  const writes = useWritesEnabled();
  const [picked, setPicked] = useState<string | null>(null);
  const names = useWolfNames();
  const list = { load: loadOf(names), reload: names.refresh };
  if (list.load.status === "error")
    return (
      <StateBlock kind="error" text={friendlyLoadError({ code: list.load.code, message: list.load.message }, "this page")} onRetry={() => void list.reload()} />
    );
  if (list.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
  const wolves = list.load.data.wolves;
  if (wolves === null) return <StateBlock kind="empty" text="Only the owner can change wolf settings." />;
  if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
  const name = picked && wolves.includes(picked) ? picked : wolves[0]!;
  return (
    <div className="pb-6">
      <OfflineNote offline={!writes} />
      <SectionTitle>Wolves</SectionTitle>
      <SettingsRow label="Wolf">
        <SelectBox label="Wolf" value={name} options={wolves.map((w) => ({ value: w, label: w }))} onChange={setPicked} />
      </SettingsRow>
      <WolfModels key={name} name={name} />
    </div>
  );
}

function WolfModels({ name }: { name: string }): ReactNode {
  const catalogQ = useModelCatalog(name); // this wolf's catalog: its plug-in provider groups and reachability
  const models: ModelRow[] = catalogQ.data ?? [];
  const writes = useWritesEnabled();
  const saves = useRowSaves();
  const entryQ = useWolfEntry(name);
  const update = useUpdateWolf();
  const phone = !useIsWide();
  const entry = { load: loadOf(entryQ), reload: entryQ.refresh };
  if (catalogQ.error) return <StateBlock kind="error" text={friendlyLoadError(catalogQ.error, "this page")} onRetry={() => void catalogQ.refresh()} />;
  if (!catalogQ.data) return <StateBlock kind="loading" text="Loading models…" />;
  if (entry.load.status === "error")
    return (
      <StateBlock
        kind="error"
        text={friendlyLoadError({ code: entry.load.code, message: entry.load.message }, "this page")}
        onRetry={() => void entry.reload()}
      />
    );
  if (entry.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolf…" />;
  const { etag, wolf } = entry.load.data;
  const memory = rec(rec(wolf.runtime).memory).model;
  const save = (row: string, body: Record<string, unknown>): Promise<boolean> => saves.run(row, () => unwrap(update.run({ name, body, etag })));
  const rowsFor = (only?: readonly string[]) => (only ? models.filter((m) => only.includes(m.provider)) : models);
  const label = (id: unknown, provider?: unknown, only?: readonly string[]) => {
    const i = str(id);
    return i === undefined ? "Default" : tierLabel(rowsFor(only), i, str(provider));
  };
  const picker = (
    row: string,
    current: unknown,
    provider: unknown,
    onPick: (m: { provider: string; id: string }) => Promise<boolean>,
    only?: readonly string[],
  ) => (
    <ModelPicker
      models={models}
      includeAll
      {...(only ? { providers: only } : {})}
      value={str(current) !== undefined ? tierPick(rowsFor(only), str(current)!, str(provider), only?.[0] ?? "") : null}
      onChange={(m) => (m ? onPick(m) : undefined)}
      notice={
        saves.error(row) ? (
          <p role="alert" className="px-3.5 pt-2 font-ui text-xs text-destructive">
            {saves.error(row)}
          </p>
        ) : undefined
      }
      busy={saves.pending(row)}
      phone={phone}
      disabled={!writes}
      trigger={({ open, toggle }) => <ModelSelectTrigger label={row} name={label(current, provider, only)} open={open} toggle={toggle} disabled={!writes} />}
    />
  );
  return (
    <>
      <SettingsRow label="Memory model" hint="Memory runs on Anthropic models." pending={saves.pending("Memory model")} error={saves.error("Memory model")}>
        {picker("Memory model", memory, undefined, (m) => save("Memory model", { runtime: { memory: { model: m.id } } }), MEMORY_MODEL_PROVIDERS)}
      </SettingsRow>
      {TIERS.map((tier) => {
        const ref = rec(rec(wolf.tiers)[tier]);
        const provider = str(ref.provider) ?? "anthropic";
        const row = `${tier[0]!.toUpperCase()}${tier.slice(1)} model`;
        return (
          <SettingsRow key={tier} label={row} hint={`Runs on ${providerLabel(provider)}`} pending={saves.pending(row)} error={saves.error(row)}>
            {picker(row, ref.model, provider, (m) => save(row, { tiers: { [tier]: { provider: m.provider, model: m.id } } }))}
          </SettingsRow>
        );
      })}
    </>
  );
}
