// How it works → Turn assembly drawn as a context stack: a flow strip, a window bar, then the prompt's blocks in four bands.
import type { PromptView, SystemMap } from "@wolfpack/protocol";
import { ArrowRight, Repeat } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { loadOf } from "../../../shared/query/hooks";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { StateBlock } from "../../../shared/ui/page";
import { PromptSheet, tk } from "../../../shared/ui/prompt-reader";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
import { useModelCatalog } from "../../../shared/query/frame-hooks";
import { useWolfPrompts, useWolfTiers } from "../hooks";
import { buildStack, windowFor, type BandId, type StackRow } from "../model/context-stack";
import { modelName } from "../model/system-map";
import { SettingsPromptReader } from "./prompt-reader-bound";

const BAND_BG: Record<BandId, string> = {
  system: "bg-primary",
  request: "bg-status-attention",
  tools: "bg-status-online",
  conversation: "bg-muted-foreground",
};
const CHIP = "inline-flex min-h-8 items-center whitespace-nowrap rounded-full border border-border bg-card px-3 text-xs";

function Strip({ classifier }: { classifier: string | null }): ReactNode {
  const steps = ["Owner message", "wolfd builds context", "Main model", "Tool calls / sub-agents", "Reply"];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1.5" aria-label="Turn flow">
      {steps.map((s, i) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          {i > 0 ? <ArrowRight aria-hidden="true" className="size-3 text-muted-foreground" /> : null}
          <span className={CHIP}>
            {s}
            {s.startsWith("Tool") ? <Repeat aria-label="loops back to the main model" className="ml-1.5 size-3 text-muted-foreground" /> : null}
          </span>
          {i === 0 && classifier ? <span className={`${CHIP} border-dashed text-muted-foreground`}>Focus classifier · {classifier}</span> : null}
        </span>
      ))}
    </div>
  );
}

export function ContextStack({ map, wolf, steps }: { map: SystemMap; wolf: string; steps: boolean }): ReactNode {
  const q = useWolfPrompts(wolf);
  const load = loadOf(q);
  const tiers = useWolfTiers(wolf).data?.tierModels;
  const models = useModelCatalog().data;
  const prompts = load.status === "ready" ? (load.data.prompts as PromptView[]) : null;
  const stack = useMemo(() => buildStack(map.codeSteps, prompts), [map, prompts]);
  const mainId = tiers?.strong ?? tiers?.main ?? Object.values(tiers ?? {})[0];
  const win = windowFor(models, mainId) ?? windowFor(models, mainId?.split("/").pop());
  const [open, setOpen] = useState<string | null>(null);
  const [hot, setHot] = useState<BandId | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const call = map.modelCalls[0];
  const classifier = call ? modelName(call.tier ?? "fast", tiers) : null;
  const prompt = prompts?.find((p) => p.id === open) ?? null;
  const sizes = stack.bands.map((b) => ({ id: b.id, n: b.rows.reduce((a, r) => a + (r.tokens ?? 0), 0) }));

  if (steps) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">The prompt is built top to bottom in this order.</p>
        {stack.bands.map((b) => (
          <section key={b.id}>
            <h3 className="text-sm font-medium">
              {b.title} <span className="font-normal text-muted-foreground">· {b.note}</span>
            </h3>
            <ol className="mt-1 list-decimal pl-6 text-sm">
              {b.rows.map((r) => (
                <li key={r.id}>{r.label}</li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    );
  }
  const row = (r: StackRow): ReactNode => {
    const body = (
      <>
        <span className="min-w-0 flex-1 truncate">{r.label}</span>
        <span className="hidden shrink-0 text-xs text-muted-foreground @xl:inline">{r.source}</span>
        <span className="w-24 shrink-0 text-right text-xs text-muted-foreground">
          {r.tokens === null ? (r.sizeNote ?? (load.status === "loading" ? "…" : "")) : tk(r.tokens)}
        </span>
        {r.tokens === null ? (
          <span aria-hidden="true" className="hidden w-16 shrink-0 @xl:block" />
        ) : (
          <span aria-hidden="true" className="hidden h-1 w-16 shrink-0 overflow-hidden rounded bg-accent @xl:block">
            <span className={`block h-full ${BAND_BG[r.band]}`} style={{ width: `${Math.round((r.share ?? 0) * 100)}%` }} />
          </span>
        )}
        <span className="w-12 shrink-0 text-right text-[11px] uppercase text-muted-foreground">{r.tag}</span>
      </>
    );
    const cls = `flex min-h-[42px] w-full items-center gap-3 border-t border-border px-3.5 py-2 text-left text-sm first:border-t-0 ${hot === r.band ? "bg-accent" : ""}`;
    return r.openable ? (
      <button key={r.id} type="button" onClick={() => setOpen(r.id)} className={`${cls} hover:bg-accent`}>
        {body}
      </button>
    ) : (
      <div key={r.id} className={cls}>
        {body}
      </div>
    );
  };
  return (
    <div>
      <Strip classifier={classifier} />
      {load.status === "error" ? (
        <StateBlock
          kind="error"
          text={friendlyLoadError(q.error ?? { code: load.code, message: load.message }, "prompt texts")}
          onRetry={() => void q.refresh()}
        />
      ) : null}
      <div className="mb-6">
        <div className="mb-1.5 flex items-baseline justify-between text-xs text-muted-foreground">
          <span>Context window</span>
          <span>{stack.total === null ? "Sizes loading…" : `${tk(stack.total)}${win ? ` of ${tk(win).replace("≈", "")}` : ""}`}</span>
        </div>
        <div className="flex h-3 w-full overflow-hidden rounded bg-accent" role="img" aria-label="Share of the context window by band">
          {sizes
            .filter((s) => s.n > 0)
            .map((s) => (
              <button
                key={s.id}
                type="button"
                aria-label={stack.bands.find((b) => b.id === s.id)?.title}
                onMouseEnter={() => setHot(s.id)}
                onMouseLeave={() => setHot(null)}
                onClick={() => setHot(hot === s.id ? null : s.id)}
                className={`h-full ${BAND_BG[s.id]}`}
                style={{ width: `${(s.n / (win ?? stack.total ?? 1)) * 100}%` }}
              />
            ))}
        </div>
      </div>
      {stack.bands.map((b) => (
        <SettingsGroup key={b.id} title={`${b.title} · ${b.note}`}>
          {b.id === "tools" && b.rows.length > 4 && !toolsOpen ? (
            <button
              type="button"
              onClick={() => setToolsOpen(true)}
              className="flex min-h-[42px] w-full items-center gap-3 px-3.5 py-2 text-left text-sm hover:bg-accent"
            >
              <span className="flex-1">{b.rows.length} tool schemas</span>
              <span className="text-xs text-muted-foreground">{tk(b.rows.reduce((a, r) => a + (r.tokens ?? 0), 0))}</span>
            </button>
          ) : b.rows.length ? (
            b.rows.map(row)
          ) : (
            <p className="px-3.5 py-2.5 text-sm text-muted-foreground">{load.status === "loading" ? "Loading…" : "None reported"}</p>
          )}
        </SettingsGroup>
      ))}
      {prompt ? (
        <PromptSheet title={prompt.label} label={`Prompt for ${prompt.label}`} onClose={() => setOpen(null)}>
          <SettingsPromptReader key={prompt.id} p={prompt} wolf={wolf} canEdit={false} />
        </PromptSheet>
      ) : null}
    </div>
  );
}
