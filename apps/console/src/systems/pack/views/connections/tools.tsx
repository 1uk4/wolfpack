"use client";
import type { ConnectionKind, ConnectionTool, ToolRule, ToolStatus } from "@wolfpack/protocol";
import { useState, type ReactNode } from "react";
import { Button, Chip } from "../../../../shared/ui/page";
import { SettingsGroup } from "../../../../shared/ui/settings-rows";
import { TOOL_GROUPS, toolGroup } from "../../model/connections";
import { POSTHOG_ROWS } from "../../model/posthog-rows";
import { expandServiceRows, type ServiceRowView } from "../../model/service-rows";
import { HINT, INPUT } from "./parts";

const PAGE = 25;
const STATUS_CHIP: Partial<Record<ToolStatus, { tone: "warn" | "idle"; text: string }>> = {
  changed: { tone: "warn", text: "Changed, review" },
  blocked: { tone: "idle", text: "Blocked for the pack" },
  unavailable: { tone: "idle", text: "Unavailable" },
};
type Save = (rules: ToolRule[]) => void;

function Choice({
  name,
  pressed,
  allow,
  off,
  disabled,
  save,
}: {
  name: string;
  pressed: "off" | "allow" | null;
  allow: ToolRule[];
  off: ToolRule[];
  disabled: boolean;
  save: Save;
}): ReactNode {
  const button = (label: string, value: "off" | "allow" | "ask", rules: ToolRule[]) => (
    <button
      type="button"
      aria-pressed={pressed === value}
      disabled={disabled || rules.length === 0}
      title={value === "ask" ? "Not built yet" : undefined}
      onClick={() => save(rules)}
      className="min-h-11 rounded-md px-2.5 text-xs text-muted-foreground disabled:opacity-50 md:min-h-9 aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground"
    >
      {label}
    </button>
  );
  return (
    <span role="group" aria-label={name} className="ml-auto inline-flex shrink-0 rounded-lg border border-border p-0.5">
      {button("Off", "off", off)}
      {button("Allow", "allow", allow)}
      {button("Ask first", "ask", [])}
    </span>
  );
}

const Item = ({ children }: { children: ReactNode }): ReactNode => (
  <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-t border-border px-3.5 py-2.5 text-sm first:border-t-0">{children}</div>
);

const memberText = (s: ToolStatus) => STATUS_CHIP[s]?.text ?? (s === "allowed" ? "Allowed" : "Off");

function rowNote(row: ServiceRowView): string | null {
  const count = (s: ToolStatus) => row.members.filter((m) => m.status === s).length;
  const blocked = count("blocked");
  const missing = count("unavailable");
  const parts: string[] = [];
  if (row.state === "partly") parts.push("Only some of these tools are allowed.");
  if (blocked || missing) {
    const why = [blocked ? `${blocked} blocked for the pack` : "", missing ? `${missing} not offered by the service now` : ""].filter(Boolean);
    parts.push(`${row.members.length - blocked - missing} of ${row.members.length} available (${why.join(", ")}).`);
  }
  return parts.length ? parts.join(" ") : null;
}

function Confirm({
  text,
  names,
  label,
  onConfirm,
  onCancel,
}: {
  text: ReactNode;
  names: { name: string; description?: string }[];
  label: string;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactNode {
  return (
    <div role="alert" className="flex w-full flex-col items-start gap-2 rounded-xl border border-border px-3 py-2.5">
      <p>{text}</p>
      {names.length ? (
        <ul className="text-xs">
          {names.map(({ name, description }) => (
            <li key={name} className="[overflow-wrap:anywhere]">
              <code>{name}</code>
              {description ? (
                <span className="block max-h-40 overflow-y-auto whitespace-pre-wrap text-muted-foreground">
                  <bdi>{description}</bdi>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <span className="flex max-w-full flex-wrap gap-2 [overflow-wrap:anywhere]">
        <Button onClick={onConfirm}>{label}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </span>
    </div>
  );
}

function PostHogRow({ row, tools, disabled, save }: { row: ServiceRowView; tools: ConnectionTool[]; disabled: boolean; save: Save }): ReactNode {
  const [asking, setAsking] = useState<{ what: "allow" | "review"; hashes: string } | null>(null);
  const chip = row.state === "partly" ? { tone: "warn" as const, text: "Partly allowed" } : STATUS_CHIP[row.state as ToolStatus];
  const note = rowNote(row);
  const changed = row.needsReview.map((r) => r.tool);
  const reviewing = asking?.what === "review";
  const rules = reviewing ? row.needsReview : row.allow;
  const ask = (what: "allow" | "review") => setAsking({ what, hashes: JSON.stringify(what === "review" ? row.needsReview : row.allow) });
  const choose = (next: ToolRule[]) => {
    if (row.warning && next[0]?.mode === "allow") return ask("allow");
    setAsking(null);
    save(next);
  };
  return (
    <Item>
      <span className="min-w-0 flex-[1_1_12rem]">
        {row.label} {chip ? <Chip tone={chip.tone}>{chip.text}</Chip> : null}
        <span className={`block ${HINT}`}>{row.reads}</span>
        {row.warning ? <span className="block text-xs font-medium">Warning: {row.warning}</span> : null}
        {note ? <span className="block text-xs">{note}</span> : null}
      </span>
      <Choice
        name={row.label}
        pressed={row.state === "allowed" ? "allow" : row.state === "off" ? "off" : null}
        allow={row.allow}
        off={row.off}
        disabled={disabled}
        save={choose}
      />
      {changed.length ? (
        <div className="flex w-full flex-col items-start gap-1 text-xs">
          <span className="[overflow-wrap:anywhere]">{changed.join(", ")}</span>
          <Button disabled={disabled} onClick={() => ask("review")}>
            Review and allow
          </Button>
        </div>
      ) : null}
      {asking && rules.length && asking.hashes === JSON.stringify(rules) ? (
        <Confirm
          text={[row.warning, reviewing ? "These tools are not the ones you allowed." : ""].filter(Boolean).join(" ")}
          names={reviewing ? tools.filter((t) => changed.includes(t.name)) : []}
          label={reviewing ? `Confirm: allow ${changed.length} changed` : `Confirm: allow ${row.label}`}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            save(rules);
          }}
        />
      ) : null}
      <details className="-mt-1.5 -mb-2.5 w-full md:m-0">
        <summary className="flex min-h-11 cursor-pointer items-start pt-1 text-xs text-muted-foreground md:min-h-0 md:pt-0">
          Exact tool names ({row.members.length})
        </summary>
        <ul className="flex flex-col gap-1 py-1 text-xs">
          {row.members.map((m) => (
            <li key={m.name} className="[overflow-wrap:anywhere]">
              <code>{m.name}</code>: {memberText(m.status)}
            </li>
          ))}
        </ul>
      </details>
    </Item>
  );
}

function PostHogRows({ tools, disabled, save }: { tools: ConnectionTool[]; disabled: boolean; save: Save }): ReactNode {
  return (
    <SettingsGroup title="Read">
      {expandServiceRows(POSTHOG_ROWS, tools).map((row) => (
        <PostHogRow key={row.id} row={row} tools={tools} disabled={disabled} save={save} />
      ))}
    </SettingsGroup>
  );
}

/** `label` replaces the tool's own name and description; `locked` says why it can't be allowed. */
export function ToolItem({
  tool,
  label,
  locked,
  disabled,
  save,
}: {
  tool: ConnectionTool;
  label?: string;
  locked?: string;
  disabled: boolean;
  save: Save;
}): ReactNode {
  const [more, setMore] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const chip = STATUS_CHIP[tool.status];
  const description = locked ? "" : (tool.description ?? "");
  const allow: ToolRule[] =
    !locked && tool.hash && tool.status !== "blocked" && tool.status !== "unavailable" ? [{ tool: tool.name, mode: "allow", hash: tool.hash }] : [];
  const changed = tool.status === "changed";
  return (
    <Item>
      <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">
        <bdi>{label ?? tool.name}</bdi> {chip ? <Chip tone={chip.tone}>{chip.text}</Chip> : null}
        {description ? (
          <span className={`block whitespace-pre-wrap ${HINT} ${more ? "" : "line-clamp-2"}`}>
            <bdi>{description}</bdi>
          </span>
        ) : null}
        {description.length > 120 ? (
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="min-h-11 text-xs underline md:min-h-6">
            {more ? "Show less" : "Show all"}
          </button>
        ) : null}
        {locked ? <span className="block text-xs">{locked}</span> : null}
        {changed && !locked ? <span className="block text-xs">This is not the tool you allowed. Read it, then allow it again.</span> : null}
      </span>
      <Choice
        name={label ?? tool.name}
        pressed={tool.status === "allowed" ? "allow" : "off"}
        allow={changed ? [] : allow}
        off={[{ tool: tool.name, mode: "off" }]}
        disabled={disabled}
        save={(rules) => {
          setReviewing(null);
          save(rules);
        }}
      />
      {changed && allow.length ? (
        <div className="w-full">
          <Button disabled={disabled} onClick={() => setReviewing(tool.hash ?? null)}>
            Review and allow
          </Button>
        </div>
      ) : null}
      {changed && reviewing !== null && reviewing === tool.hash ? (
        <Confirm
          text={
            <span className="block whitespace-pre-wrap [overflow-wrap:anywhere]">
              <bdi>{description || "The service gives no description."}</bdi>
            </span>
          }
          names={[{ name: tool.name }]}
          label={`Confirm: allow ${tool.name}`}
          onCancel={() => setReviewing(null)}
          onConfirm={() => {
            setReviewing(null);
            save(allow);
          }}
        />
      ) : null}
    </Item>
  );
}

function ToolGroupList({ title, tools, disabled, save }: { title: string; tools: ConnectionTool[]; disabled: boolean; save: Save }): ReactNode {
  const [shown, setShown] = useState(PAGE);
  return (
    <div>
      <SettingsGroup title={`${title} (${tools.length})`}>
        {tools.slice(0, shown).map((t) => (
          <ToolItem key={t.name} tool={t} disabled={disabled} save={save} />
        ))}
        {tools.length > shown ? (
          <button type="button" onClick={() => setShown(shown + PAGE)} className="min-h-11 w-full border-t border-border text-sm">
            Show {Math.min(PAGE, tools.length - shown)} more of {tools.length - shown}
          </button>
        ) : null}
      </SettingsGroup>
    </div>
  );
}

export function Tools({ service, tools, disabled, save }: { service: ConnectionKind; tools: ConnectionTool[]; disabled: boolean; save: Save }): ReactNode {
  const [search, setSearch] = useState("");
  if (service === "posthog") return <PostHogRows tools={tools} disabled={disabled} save={save} />;
  const needle = search.trim().toLowerCase();
  const found = needle ? tools.filter((t) => `${t.name}\n${t.description ?? ""}`.toLowerCase().includes(needle)) : tools;
  return (
    <div className="flex flex-col gap-2">
      <p className={HINT}>The service says this about itself. It is not proof.</p>
      <input
        type="search"
        aria-label="Search tools"
        placeholder="Search tools"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className={`${INPUT} w-full flex-none`}
      />
      {found.length === 0 ? <p className={HINT}>{needle ? "No tool matches." : "The service offers no tools."}</p> : null}
      {TOOL_GROUPS.map((title) => {
        const group = found.filter((t) => toolGroup(t) === title);
        return group.length ? <ToolGroupList key={title} title={title} tools={group} disabled={disabled} save={save} /> : null;
      })}
    </div>
  );
}
