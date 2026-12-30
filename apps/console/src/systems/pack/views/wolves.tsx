"use client";
import type { PromptView } from "@wolfpack/protocol";
import { ArrowLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MEMORY_MODEL_PROVIDERS } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { loadOf, unwrap, useNoticed, type Load } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { useRestartWolf, usePutWolfSettings, useWolfSettings } from "../hooks";
import { ModelPicker, ModelSelectTrigger } from "../../../shared/chat-bar/model-picker";
import { tierLabel, tierPick } from "../../../shared/chat-bar/model-picker-rules";
import { useModelCatalog } from "../../../shared/query/frame-hooks";
import { useIsWide } from "../../../shared/ui/use-media";
import { colourPatch, colourSwatches } from "../model/wolf-colour";
import { useFramePresence, useFrameThreads } from "../../../shared/shell/frame-data";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { wolfColorOf, wolfColorStyle } from "../../../shared/wolf-color";
import { usePutPrompt, useResetPrompt, useRetireWolfTo, useUpdateWolf, useWolf, useWolfPrompts } from "../hooks";
import { estimateTokens } from "../../../shared/ui/prompt-text";
import { PromptReader, PromptSheet, tk } from "../../../shared/ui/prompt-reader";
import { filterByScope, PROMPT_SCOPES, promptScope, type PromptScope } from "../model/wolf-prompt-scopes";
import { SettingsGoRow, SettingsGroup } from "../../../shared/ui/settings-rows";
import { useHashPath, useHashQuery } from "../../../shared/shell/route-seam";
import { connectionsHref } from "../model/connections";
import { Connections } from "./connections/connections";
import { Notice } from "./notice";
import { SettingsActions } from "./settings-actions";

const FIELD = "min-h-11 rounded-md border border-border bg-transparent px-2 text-sm";

/** One wolf: restart bar, colour, pack entry, prompts, retire. `#/pack?section=wolves&wolf=<name>`. */
export function WolfPage({ name, embedded = false }: { name: string; embedded?: boolean }): ReactNode {
  return useHashQuery().has("connections") ? <Connections wolf={name} embedded={embedded} /> : <WolfSettings name={name} embedded={embedded} />;
}

function ConnectionsRow(): ReactNode {
  const path = useHashPath();
  const query = useHashQuery();
  return (
    <SettingsGroup>
      <SettingsGoRow href={connectionsHref(path, query, { connections: "list" })}>Connections</SettingsGoRow>
    </SettingsGroup>
  );
}

function WolfSettings({ name, embedded }: { name: string; embedded: boolean }): ReactNode {
  const q = useWolf(name);
  return (
    <div className={embedded ? "flex flex-col gap-4 py-3" : "flex flex-col gap-4 px-4 py-3"}>
      {embedded ? null : (
        <a href={hashRoute("/pack", { section: "wolves" })} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft aria-hidden="true" className="size-4" /> Wolves
        </a>
      )}
      {embedded ? null : <h2 className="text-lg font-medium">{name}</h2>}
      <QueryView load={loadOf(q)} loadingText="Loading wolf…" onRetry={q.refresh}>
        {(d) => (
          <>
            <RestartBar name={name} embedded={embedded} />
            <ConnectionsRow />
            <EntryPanel name={name} etag={d.etag} wolf={d.wolf} embedded={embedded} />
            <HostSettings name={name} etag={d.etag} wolf={d.wolf} embedded={embedded} />
            <PromptsPanel name={name} embedded={embedded} />
            <RetirePanel name={name} etag={d.etag} retired={d.wolf.status === "retired"} embedded={embedded} />
          </>
        )}
      </QueryView>
    </div>
  );
}

/** A titled inset card in Settings; the plain section elsewhere. */
function Card({ embedded, title, label, children }: { embedded: boolean; title: string; label: string; children: ReactNode }): ReactNode {
  if (!embedded)
    return (
      <section aria-label={label} className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {children}
      </section>
    );
  return (
    <section aria-label={label}>
      <SettingsGroup title={title}>
        <div className="flex flex-col text-sm [&>p]:px-3.5 [&>p]:py-2">{children}</div>
      </SettingsGroup>
    </section>
  );
}

function RestartBar({ name, embedded }: { name: string; embedded: boolean }): ReactNode {
  const writes = useWritesEnabled();
  const restart = useNoticed(useRestartWolf());
  return (
    <>
      <SettingsActions embedded={embedded}>
        <Button disabled={!writes || restart.busy} onClick={() => restart.run({ name }, `Restart sent to ${name}.`)}>
          <RefreshCw aria-hidden="true" className="size-4" /> Restart
        </Button>
        {embedded ? null : <Notice notice={restart.notice} />}
      </SettingsActions>
      {embedded ? <Notice notice={restart.notice} /> : null}
    </>
  );
}

/** One inset row: label left, control right, the standard row height. */
function FieldRow({ label, children }: { label: ReactNode; children: ReactNode }): ReactNode {
  return (
    <div className="flex min-h-[42px] items-center gap-3 border-t border-border px-3.5 py-2 text-sm first:border-t-0">
      <span className="min-w-0 flex-1">{label}</span>
      <span className="flex min-w-0 flex-wrap items-center justify-end gap-2">{children}</span>
    </div>
  );
}

function EntryPanel({ name, etag, wolf, embedded }: { name: string; etag: string; wolf: Record<string, unknown>; embedded: boolean }): ReactNode {
  const writes = useWritesEnabled();
  const update = useNoticed(useUpdateWolf());
  const presence = useFramePresence().load;
  const threads = useFrameThreads().load;
  const persona = (wolf.persona ?? {}) as Record<string, unknown> & { color?: string };
  const current = wolfColorOf(
    { name, color: persona.color ?? (presence.status === "ready" ? presence.data.find((p) => p.name === name)?.color : undefined) },
    threads.status === "ready" ? threads.data.filter((t) => t.wolf === name) : undefined,
  );
  const pick = (key: string) => void update.run({ name, etag, body: colourPatch(persona, key) }, "Colour saved.");
  const phone = !useIsWide();
  const swatches = (
    <span role="radiogroup" aria-label="Colour" className="flex flex-wrap justify-end gap-1.5">
      {colourSwatches().map((s) => (
        <button
          key={s.key}
          type="button"
          role="radio"
          aria-checked={s.key === current}
          aria-label={s.key}
          title={s.key}
          disabled={!writes || update.busy}
          onClick={() => pick(s.key)}
          style={{ background: s.hex }}
          className={`hit-area size-6 rounded-full ${s.key === current ? "ring-2 ring-foreground ring-offset-2 ring-offset-card" : ""}`}
        />
      ))}
    </span>
  );
  return (
    <Card embedded={embedded} title="Pack entry" label="Pack entry">
      <FieldRow label="Machine">
        {String(wolf.machine ?? "?")} · {String(wolf.status ?? "active")}
      </FieldRow>
      <FieldRow label="Colour">
        <span style={{ ...wolfColorStyle(current), color: "var(--wolf-accent)" }} className="inline-flex" aria-hidden="true">
          <WolfpackMark className="size-4" />
        </span>
        {phone ? null : swatches}
      </FieldRow>
      {/* On a phone the dots are too wide for the value column and cover the label, so they go under the row. */}
      {phone ? <div className="flex justify-end px-3.5 pb-3">{swatches}</div> : null}
      <Notice notice={update.notice} />
    </Card>
  );
}

const TIERS = ["main", "smart", "fast"] as const;

/** The memory runtime's model, kept in the pack entry and saved with its etag. The memory runtime runs only MEMORY_MODEL_PROVIDERS. */
function MemoryModelRow({ name, etag, wolf }: { name: string; etag: string; wolf: Record<string, unknown> }): ReactNode {
  const writes = useWritesEnabled();
  const update = useNoticed(useUpdateWolf());
  const catalog = useModelCatalog(name);
  const phone = !useIsWide();
  const models = (catalog.data ?? []).filter((m) => (MEMORY_MODEL_PROVIDERS as readonly string[]).includes(m.provider));
  const saved = (wolf.runtime as { memory?: { model?: unknown } } | undefined)?.memory?.model;
  const current = typeof saved === "string" ? saved : undefined;
  const off = !writes || update.busy;
  const loadError =
    catalog.error && !catalog.data ? (
      <StateBlock kind="error" text={friendlyLoadError(catalog.error, "the model list")} onRetry={() => void catalog.refresh()} />
    ) : null;
  return (
    <>
      <FieldRow
        label={
          <>
            Memory model<span className="block text-xs text-muted-foreground">Memory runs on Anthropic models.</span>
          </>
        }
      >
        {/* On a phone the error is too wide for the value column, so it goes under the row. */}
        {loadError ? (
          phone ? null : (
            loadError
          )
        ) : (
          <ModelPicker
            models={models}
            includeAll
            providers={MEMORY_MODEL_PROVIDERS}
            value={current !== undefined ? tierPick(models, current, undefined, MEMORY_MODEL_PROVIDERS[0]) : null}
            onChange={async (m) => (m ? update.run({ name, etag, body: { runtime: { memory: { model: m.id } } } }, "Memory model saved.") : undefined)}
            notice={
              update.notice && !update.notice.ok ? (
                <p role="alert" className="px-3.5 pt-2 font-ui text-xs text-destructive">
                  {update.notice.text}
                </p>
              ) : undefined
            }
            phone={phone}
            busy={update.busy}
            disabled={!writes}
            trigger={({ open, toggle }) => (
              <ModelSelectTrigger
                label="Memory model"
                name={current !== undefined ? tierLabel(models, current) : "Default"}
                open={open}
                toggle={toggle}
                disabled={off}
              />
            )}
          />
        )}
      </FieldRow>
      {phone ? loadError : null}
      <Notice notice={update.notice} />
    </>
  );
}

/** Settings and models: the model each tier uses, read from the wolf's settings and saved to wolf.yaml with the view's etag, then the memory model. */
function HostSettings({ name, etag, wolf, embedded }: { name: string; etag: string; wolf: Record<string, unknown>; embedded: boolean }): ReactNode {
  const writes = useWritesEnabled();
  const q = useWolfSettings(name);
  const catalog = useModelCatalog(name);
  const phone = !useIsWide();
  const put = useNoticed(usePutWolfSettings());
  const restart = useNoticed(useRestartWolf());
  const models = catalog.data ?? [];
  return (
    <Card embedded={embedded} title="Settings and models" label="Wolf settings">
      {q.error ? <p className="px-3.5 py-2 text-sm text-muted-foreground">{friendlyLoadError(q.error, "this wolf's model settings")}</p> : null}
      {q.data
        ? TIERS.map((t) => {
            const running = q.data!.tierModels[t] ?? "";
            const runningProvider = q.data!.tierProviders?.[t];
            // The view's tierModels are what the wolf runs now; the saved choice is in the parsed wolf.yaml.
            const saved = ((q.data!.config.models as Record<string, { model?: unknown; provider?: unknown }> | undefined) ?? {})[t];
            const now = typeof saved?.model === "string" && saved.model ? saved.model : running;
            const nowProvider =
              typeof saved?.model === "string" && saved.model ? (typeof saved.provider === "string" ? saved.provider : undefined) : runningProvider;
            const pending = running !== "" && now !== running;
            const key = `models.${t}.model`;
            const off = !writes || !q.data!.editable.includes(key);
            return (
              <FieldRow key={t} label={`${t[0]!.toUpperCase()}${t.slice(1)} model`}>
                <ModelPicker
                  models={models}
                  includeAll
                  value={now ? tierPick(models, now, nowProvider) : null}
                  onChange={async (m) =>
                    m
                      ? put.run(
                          { name, etag: q.data!.etag, set: { [`models.${t}.provider`]: m.provider, [key]: m.id } },
                          `${t[0]!.toUpperCase()}${t.slice(1)} model saved. It applies after a restart.`,
                        )
                      : undefined
                  }
                  notice={
                    put.notice && !put.notice.ok ? (
                      <p role="alert" className="px-3.5 pt-2 font-ui text-xs text-destructive">
                        {put.notice.text}
                      </p>
                    ) : undefined
                  }
                  phone={phone}
                  busy={put.busy}
                  disabled={off}
                  trigger={({ open, toggle }) => (
                    <ModelSelectTrigger
                      label={`${t} model`}
                      name={now ? tierLabel(models, now, nowProvider) : "Not set"}
                      open={open}
                      toggle={toggle}
                      disabled={off || put.busy}
                    />
                  )}
                />
                {pending ? (
                  <>
                    <span className="text-xs text-muted-foreground">
                      Saved. Restart {name} to use it (running: {tierLabel(models, running, runningProvider)}).
                    </span>
                    <Button disabled={!writes || restart.busy} busy={restart.busy} onClick={() => void restart.run({ name }, `Restart sent to ${name}.`)}>
                      Restart
                    </Button>
                  </>
                ) : null}
              </FieldRow>
            );
          })
        : null}
      <MemoryModelRow name={name} etag={etag} wolf={wolf} />
      <Notice notice={put.notice} />
      <Notice notice={restart.notice} />
    </Card>
  );
}

/** The load with its error text replaced by one plain line (no route text or schema errors). */
function friendly<T>(load: Load<T>, err: unknown): Load<T> {
  return load.status === "error"
    ? {
        status: "error",
        message: friendlyLoadError((err ?? { code: load.code, message: load.message }) as Parameters<typeof friendlyLoadError>[0], "prompt texts"),
      }
    : load;
}

function PromptsPanel({ name, embedded }: { name: string; embedded: boolean }): ReactNode {
  const q = useWolfPrompts(name);
  const put = usePutPrompt();
  const reset = useResetPrompt();
  const [scope, setScope] = useState<PromptScope>("all");
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card embedded={embedded} title="Prompts" label="Prompts">
      <div role="tablist" aria-label="Prompt scope" className="inline-flex w-fit max-w-full overflow-x-auto rounded-lg border border-border p-0.5">
        {PROMPT_SCOPES.map((s) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={scope === s.key}
            className="min-h-11 shrink-0 rounded-md px-3 text-sm aria-selected:bg-accent aria-selected:font-medium md:min-h-8"
            onClick={() => setScope(s.key)}
          >
            {s.label}
          </button>
        ))}
      </div>
      <QueryView load={friendly(loadOf(q), q.error)} loadingText="Loading prompts…" onRetry={q.refresh}>
        {(rows) => {
          const shown = filterByScope(rows, scope);
          const openRow = rows.find((r) => r.id === open) ?? null;
          return (
            <>
              <ul aria-label="Prompts" className="flex flex-col">
                {shown.map((p) => (
                  <li key={p.id} className="border-t border-border first:border-t-0">
                    <button
                      type="button"
                      onClick={() => setOpen(p.id)}
                      className="flex min-h-11 w-full items-center gap-3 px-1 py-2 text-left text-sm hover:bg-accent"
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">{p.label}</span>
                      <span className="shrink-0 rounded bg-accent px-1.5 text-[10px] uppercase text-muted-foreground">{promptScope(p.id)}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{tk(estimateTokens(p.text))}</span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              {openRow ? (
                <PromptSheet title={openRow.label} label={`Prompt ${openRow.label}`} onClose={() => setOpen(null)}>
                  <PromptReader
                    key={openRow.id}
                    p={openRow as unknown as PromptView}
                    canEdit={openRow.editable}
                    onSave={(text) => unwrap(put.run({ name, id: openRow.id, text, etag: openRow.etag }))}
                    onReset={() => unwrap(reset.run({ name, id: openRow.id, etag: openRow.etag }))}
                  />
                </PromptSheet>
              ) : null}
            </>
          );
        }}
      </QueryView>
    </Card>
  );
}

function RetirePanel({ name, etag, retired, embedded }: { name: string; etag: string; retired: boolean; embedded: boolean }): ReactNode {
  const writes = useWritesEnabled();
  const retire = useNoticed(useRetireWolfTo());
  const to = useRef<HTMLInputElement>(null);
  const doRetire = () => retire.run({ name, etag, ...(to.current?.value.trim() ? { reassignTo: to.current.value.trim() } : {}) }, `${name} retired.`);
  if (retired) return <p className="text-sm text-muted-foreground">{name} is retired.</p>;
  return (
    <Card embedded={embedded} title="Retire" label="Retire">
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Reassign work to" placeholder="Reassign work to (wolf)" className={FIELD} ref={to} />
        {embedded ? null : <ConfirmButton label="Retire" disabled={!writes || retire.busy} onConfirm={doRetire} />}
      </div>
      <Notice notice={retire.notice} />
      {embedded ? (
        <SettingsActions embedded>
          <ConfirmButton label="Retire" disabled={!writes || retire.busy} onConfirm={doRetire} />
        </SettingsActions>
      ) : null}
    </Card>
  );
}
