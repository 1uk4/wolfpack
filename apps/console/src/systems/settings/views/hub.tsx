"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
// Settings > Hub: the hub's version, minimum client and which secrets are set (never a value). Read-only: the hub has no settings write yet.
import type { ReactNode } from "react";
import { loadOf } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useHubSettings } from "../hooks";
import { SettingsRow } from "./controls";

/** Flattens the hub's config into `path -> set / not set` for secrets (`{ set }` leaves) and the plain value for the rest. */
function configRows(config: Record<string, unknown>, prefix = ""): { path: string; value: string }[] {
  return Object.entries(config).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (typeof o.set === "boolean" && Object.keys(o).length === 1) return [{ path, value: o.set ? "set" : "not set" }];
      return configRows(o, path);
    }
    return [{ path, value: typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "…" }];
  });
}

export function HubSection(): ReactNode {
  const q = useHubSettings();
  const load = loadOf(q);
  if (load.status === "error")
    return <StateBlock kind="error" text={friendlyLoadError({ code: load.code, message: load.message }, "this page")} onRetry={() => void q.refresh()} />;
  if (load.status !== "ready") return <StateBlock kind="loading" text="Loading hub settings…" />;
  const s = load.data.settings;
  if (!s) return <StateBlock kind="empty" text="Only the owner can see hub settings." />;
  return (
    <div className="pb-6">
      <p className="mx-1 mb-1.5 text-xs text-muted-foreground">Read-only here. Changed in the pack file on the hub.</p>
      <SettingsGroup>
        <SettingsRow label="Version">
          <span className="text-sm">{s.version}</span>
        </SettingsRow>
        <SettingsRow label="Minimum client">
          <span className="text-sm">{s.minClientVersion ?? "none"}</span>
        </SettingsRow>
        {configRows(s.config).map((r) => (
          <SettingsRow key={r.path} label={r.path}>
            <span className="block max-w-[50cqw] text-right text-sm [overflow-wrap:anywhere]">{r.value}</span>
          </SettingsRow>
        ))}
      </SettingsGroup>
    </div>
  );
}
