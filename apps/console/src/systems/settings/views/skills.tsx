"use client";
// Settings > Skills: `#/settings?page=skills[&wolf=<name>][&skill=<id>[&source=pack]|&new=1]`. No wolf: the pack-wide skills. One list and one
// editor for both. The address says what is open.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { loadOf } from "../../../shared/query/hooks";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, Chip, StateBlock } from "../../../shared/ui/page";
import { useHubSettings, useSkills, useWolfNames, type SkillRow } from "../hooks";
import { OfflineNote, SelectBox, SettingsRow } from "./controls";
import { SkillEditor, skillLoadError } from "./skill-editor";

const WHAT_A_SKILL_IS = "A skill is a saved set of instructions that a wolf reads when a task calls for it.";

/** Why a row is not the plain case; null when there is nothing to say. */
function statusOf(row: SkillRow, rows: readonly SkillRow[], scope: string): string[] {
  const out: string[] = [];
  if (scope && row.source === "pack") out.push("Pack-wide");
  if (row.overridden) {
    const own = rows.some((r) => r.source === "wolf" && (r.id === row.id || r.name === row.name));
    out.push(row.source === "pack" && own ? "Overridden by this wolf's own skill" : "Overridden");
  }
  if (row.readOnly) out.push("Read-only");
  if (row.typedOnly) out.push("Typed only");
  return out;
}

interface Open {
  /** Null: a new skill. */
  id: string | null;
  /** A pack skill has one editor, the pack-wide one, even when opened from a wolf's list. */
  source: "wolf" | "pack";
}

export function SkillsSection(): ReactNode {
  const query = useHashQuery();
  const scope = query.get("wolf") ?? "";
  const skill = query.get("skill");
  const source = scope && query.get("source") !== "pack" ? "wolf" : "pack";
  const open = skill || query.get("new") ? { id: skill || null, source: source as Open["source"] } : null;
  return <ScopeSkills key={scope} scope={scope} open={open} />;
}

const rowKey = (source: string, id: string): string => `${source}/${id}`;

function ScopeSkills({ scope, open }: { scope: string; open: Open | null }): ReactNode {
  const writes = useWritesEnabled();
  const hub = useHubSettings();
  const viewer = hub.data !== undefined && hub.data.settings === null;
  const names = useWolfNames().data?.wolves ?? [];
  const [done, setDone] = useState<string | null>(null);
  const canWrite = writes && !viewer;
  const q = useSkills(scope);
  const load = loadOf(q);
  const listed: Record<string, string> = scope ? { page: "skills", wolf: scope } : { page: "skills" };
  const pick = (wolf: string): void => goTo(hashRoute("/settings", wolf ? { page: "skills", wolf } : { page: "skills" }));
  const start = (to: Record<string, string>): void => {
    setDone(null);
    goTo(hashRoute("/settings", { ...listed, ...to }));
  };
  // Back in the list, focus returns to what opened the editor.
  const box = useRef<HTMLDivElement | null>(null);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (open) {
      opened.current = open.id === null ? "" : rowKey(open.source, open.id);
      return;
    }
    if (opened.current === null || load.status !== "ready") return;
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-skill]") ?? [])];
    const to = rows.find((el) => el.getAttribute("data-skill") === opened.current) ?? box.current?.querySelector<HTMLElement>("[data-new-skill] button");
    to?.focus?.();
    opened.current = null;
  }, [open, load.status]);
  const notes = (
    <>
      <OfflineNote offline={!writes} />
      {viewer ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          Only the owner can change skills. You can read them here.
        </p>
      ) : null}
    </>
  );
  if (open) {
    const editScope = open.source === "pack" ? "" : scope;
    return (
      <div className="pb-6">
        {notes}
        <SkillEditor
          key={JSON.stringify([editScope, open.id])}
          scope={editScope}
          id={open.id}
          canWrite={canWrite}
          onClose={(message) => {
            setDone(message ?? null);
            goTo(hashRoute("/settings", listed));
          }}
        />
      </div>
    );
  }
  const scopes = [...new Set(["", ...names, scope])].map((value) => ({ value, label: value || "All wolves" }));
  const newButton = (
    <span data-new-skill="">
      <Button disabled={!canWrite} onClick={() => start({ new: "1" })}>
        New skill
      </Button>
    </span>
  );
  const body = (): ReactNode => {
    if (load.status === "error") return <StateBlock kind="error" text={skillLoadError(q.error, scope)} onRetry={() => void q.refresh()} />;
    if (load.status !== "ready") return <StateBlock kind="loading" text="Loading skills…" />;
    const rows = load.data;
    if (rows.length === 0)
      return (
        <div role="status" className="flex flex-col items-start gap-2 py-4 text-sm">
          <p className="font-medium">No skills yet</p>
          <p className="text-muted-foreground">{WHAT_A_SKILL_IS}</p>
          {newButton}
        </div>
      );
    return (
      <>
        <ul aria-label="Skills" className="mb-3 overflow-hidden rounded-xl border border-border bg-card">
          {rows.map((r) => (
            <li key={`${r.source}/${r.id}`} className="border-t border-border first:border-t-0">
              <button
                type="button"
                data-skill={rowKey(r.source, r.id)}
                onClick={() => start(scope && r.source === "pack" ? { skill: r.id, source: "pack" } : { skill: r.id })}
                className="flex min-h-11 w-full flex-col items-start gap-0.5 px-3.5 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="flex w-full min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-medium">{r.name}</span>
                  {statusOf(r, rows, scope).map((s) => (
                    <Chip key={s}>{s}</Chip>
                  ))}
                </span>
                <span className="w-full break-words text-xs text-muted-foreground">{r.description}</span>
              </button>
            </li>
          ))}
        </ul>
        {newButton}
      </>
    );
  };
  return (
    <div ref={box} className="pb-6">
      {notes}
      <div className="mb-3 overflow-hidden rounded-xl border border-border bg-card">
        <SettingsRow label="Skills for">
          <SelectBox label="Skills for" value={scope} options={scopes} onChange={pick} />
        </SettingsRow>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">Changes apply from the wolf's next message. No restart needed.</p>
      {done ? (
        <p role="status" className="mb-3 text-sm">
          {done}
        </p>
      ) : null}
      {body()}
    </div>
  );
}
