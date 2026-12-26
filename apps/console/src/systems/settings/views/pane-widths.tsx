"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
// Settings > Pane widths: one row per routed view, listed from the manifests. The override is the `paneWidths` key of the hub pref
// `console.settings` (route path -> {px} or {ratio}), mirrored on this device (`wolfpack:pane-widths`) so a pane can read it when it opens.
// Dragging a divider still wins for the layout on screen; this only sets how a view opens beside another.
import { RotateCcw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { formatWidth, mirrorOverrides, parseWidth, readOverrides, type WidthOverrides } from "../../../shared/panes/width";
import { useSystems } from "../../../shared/shell/systems-context";
import { StateBlock } from "../../../shared/ui/page";
import { useConsoleSettings, useSaveSetting } from "../hooks";
import { CommitInput, OfflineNote, SettingsRow, useRowSaves } from "./controls";

export function PaneWidthsSection(): ReactNode {
  const writes = useWritesEnabled();
  const { systems } = useSystems();
  const load = loadOf(useConsoleSettings());
  const save = useSaveSetting();
  const [over, setOver] = useState<WidthOverrides | null>(null);
  const saves = useRowSaves();
  useEffect(() => {
    if (load.status !== "ready") return;
    const o = readOverrides(load.data.paneWidths);
    mirrorOverrides(o);
    setOver((s) => s ?? o);
  }, [load]);
  if (load.status === "loading" || load.status === "idle") return <StateBlock kind="loading" text="Loading pane widths…" />;
  if (load.status === "error") return <StateBlock kind="error" text={friendlyLoadError({ code: load.code, message: load.message }, "this page")} />;
  const current = over ?? readOverrides(load.data.paneWidths);
  const off = !writes;

  const set = (row: string, path: string, value: WidthOverrides[string] | null) =>
    saves.run(row, async () => {
      const next = { ...current };
      if (value === null) delete next[path];
      else next[path] = value;
      const saved = await unwrap(save.run({ key: "paneWidths", value: next }));
      const o = readOverrides(saved.paneWidths);
      mirrorOverrides(o);
      setOver(o);
    });

  const rows = systems.flatMap((s) => s.routes.filter((r) => r.pane).map((r) => ({ system: s.label, route: r })));
  return (
    <div className="pb-6">
      <OfflineNote offline={off} />
      <p className="mx-1 mb-1.5 text-xs text-muted-foreground">
        How wide a view is when it opens beside another. Pixels (420) or a percent (40%). Empty uses the default. Dragging the divider changes only the panes on
        screen.
      </p>
      <SettingsGroup>
        {rows.map(({ system, route }) => {
          const label = route.title === system ? route.title : `${system}: ${route.title}`;
          const pane = route.pane!;
          const saved = current[route.path];
          return (
            <SettingsRow key={route.path} label={label} hint={`Default ${formatWidth(pane.width)}`} pending={saves.pending(label)} error={saves.error(label)}>
              <CommitInput
                label={`${label} width`}
                saved={saved ? formatWidth(saved) : ""}
                placeholder={formatWidth(pane.width)}
                disabled={off}
                onCommit={(text) => {
                  const r = parseWidth(text);
                  if (!r.ok) {
                    saves.fail(label, r.error);
                    return;
                  }
                  return set(label, route.path, r.value);
                }}
              />
              {saved ? (
                <button
                  type="button"
                  aria-label={`Reset ${label} width`}
                  disabled={off}
                  onClick={() => void set(label, route.path, null)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10 disabled:opacity-50"
                >
                  <RotateCcw className="size-4" aria-hidden="true" />
                  Reset
                </button>
              ) : null}
            </SettingsRow>
          );
        })}
      </SettingsGroup>
    </div>
  );
}
