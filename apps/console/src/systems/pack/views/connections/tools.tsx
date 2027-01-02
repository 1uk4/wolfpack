"use client";
import { googleBlocks, type Connection, type ConnectionKind, type ConnectionTool, type ServiceBlock, type ToolRule, type ToolStatus } from "@wolfpack/protocol";
import { useState, type ReactNode } from "react";
import { Button, Chip } from "../../../../shared/ui/page";
import { SettingsGroup } from "../../../../shared/ui/settings-rows";
import { TOOL_GROUPS, toolGroup } from "../../model/connections";
import { POSTHOG_ROWS } from "../../model/posthog-rows";
import { expandServiceRows, shownStatus, type ServiceRowView, type ShownTool } from "../../model/service-rows";
import { visible } from "../../model/helper";
import { HINT, INPUT } from "./parts";

const PAGE = 25;
const STATUS_CHIP: Partial<Record<ToolStatus, { tone: "warn" | "idle"; text: string }>> = {
  changed: { tone: "warn", text: "Changed, review" },
  blocked: { tone: "idle", text: "Blocked for the pack" },
  unavailable: { tone: "idle", text: "Unavailable" },
};
type Save = (rules: ToolRule[], note?: string) => void;
const BLOCK_WAITS = { tone: "warn" as const, text: "Block not in force yet" };
const chipOf = (t: ShownTool) => (t.blockWaits ? BLOCK_WAITS : STATUS_CHIP[t.status]);

export function markWaitingBlocks(c: Connection, added: ServiceBlock[], tools: ConnectionTool[]): ShownTool[] {
  if (c.runsOn !== "helper" || !added.length) return tools;
  const origin = new URL(c.url).origin;
  const mine = (c.service === "google" ? googleBlocks(added) : added).filter((b) => b.service === c.service || b.service === origin);
  return tools.map((t) => (t.status === "blocked" && mine.some((b) => b.tool === undefined || b.tool === t.name) ? { ...t, blockWaits: true } : t));
}
const switchedText = (names: string[]) => `${names.length === 1 ? "it" : "they"} changed: ${names.map(visible).join(", ")}.`;
const PENDING = <Chip tone="warn">Waiting for the computer</Chip>;

function Choice({
  name,
  pressed,
  allow,
  ask,
  off,
  disabled,
  save,
}: {
  name: string;
  pressed: "off" | "allow" | "ask" | null;
  allow: ToolRule[];
  ask: ToolRule[];
  off: ToolRule[];
  disabled: boolean;
  save: Save;
}): ReactNode {
  const button = (label: string, value: "off" | "allow" | "ask", rules: ToolRule[]) => (
    <button
      type="button"
      aria-pressed={pressed === value}
      disabled={disabled || rules.length === 0}
      onClick={() => save(rules)}
      className="min-h-11 min-w-11 rounded-md px-2.5 text-xs text-muted-foreground disabled:opacity-50 md:min-h-9 md:min-w-0 aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground"
    >
      {label}
    </button>
  );
  return (
    <span role="group" aria-label={name} className="ml-auto inline-flex shrink-0 rounded-lg border border-border p-0.5">
      {button("Off", "off", off)}
      {button("Allow", "allow", allow)}
      {button("Ask first", "ask", ask)}
    </span>
  );
}

const Item = ({ children }: { children: ReactNode }): ReactNode => (
  <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-t border-border px-3.5 py-2.5 text-sm first:border-t-0">{children}</div>
);

const MEMBER_TEXT: Partial<Record<ToolStatus, string>> = { allowed: "Allowed", ask: "Ask first" };
const memberText = (s: ToolStatus, t: ShownTool | undefined) => {
  const mode = MEMBER_TEXT[s] ?? "Off";
  if (t?.blockWaits) return `${mode}. ${BLOCK_WAITS.text}`;
  return (t ? chipOf(t)?.text : STATUS_CHIP[s]?.text) ?? mode;
};

function mixedText(row: ServiceRowView): string {
  const count = (s: ToolStatus) => row.members.filter((m) => m.status === s).length;
  if (!count("ask")) return "Only some of these tools are allowed.";
  const parts = [count("allowed") ? `${count("allowed")} allowed` : "", `${count("ask")} ask first`, count("off") ? `${count("off")} off` : ""];
  return `${parts.filter(Boolean).join(", ")}.`;
}

function rowNote(row: ServiceRowView, waits: number): string | null {
  const count = (s: ToolStatus) => row.members.filter((m) => m.status === s).length;
  const blocked = count("blocked");
  const missing = count("unavailable");
  const parts: string[] = [];
  if (row.state === "partly") parts.push(mixedText(row));
  if (blocked || waits || missing) {
    const why = [
      blocked ? `${blocked} blocked for the pack` : "",
      waits ? `${waits} ${waits === 1 ? "block" : "blocks"} not in force yet` : "",
      missing ? `${missing} not offered by the service now` : "",
    ].filter(Boolean);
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
      <p className="max-w-full [overflow-wrap:anywhere]">{text}</p>
      {names.length ? (
        <ul className="text-xs">
          {names.map(({ name, description }) => (
            <li key={name} className="[overflow-wrap:anywhere]">
              <code>{visible(name)}</code>
              {description ? (
                <span className="block max-h-40 overflow-y-auto whitespace-pre-wrap text-muted-foreground">
                  <bdi>{visible(description)}</bdi>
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

interface ReviewProps {
  askFirst: boolean;
  only?: "ask" | undefined;
  disabled: boolean;
  review: (mode: "allow" | "ask") => void;
}

function ReviewButtons({ askFirst, only, disabled, review }: ReviewProps): ReactNode {
  const modes = only ? [only] : askFirst ? (["ask", "allow"] as const) : (["allow", "ask"] as const);
  return modes.map((mode) => (
    <Button key={mode} disabled={disabled} onClick={() => review(mode)}>
      {mode === "ask" ? "Review and ask first" : "Review and allow"}
    </Button>
  ));
}

function PostHogRow({ row, tools, disabled, save }: { row: ServiceRowView; tools: ShownTool[]; disabled: boolean; save: Save }): ReactNode {
  const [confirming, setConfirming] = useState<{ review: boolean; mode: "allow" | "ask"; hashes: string } | null>(null);
  const partly = row.members.some((m) => m.status === "ask") ? "Mixed" : "Partly allowed";
  const waiting = tools.filter((t) => t.blockWaits && row.members.some((m) => m.name === t.name));
  const stateChip = waiting.length && row.state !== "changed" ? BLOCK_WAITS : STATUS_CHIP[row.state as ToolStatus];
  const chip = row.state === "partly" ? { tone: "warn" as const, text: partly } : stateChip;
  const note = rowNote(row, waiting.length);
  const changed = row.needsReview.map((r) => r.tool);
  const rulesFor = (review: boolean, mode: "allow" | "ask"): ToolRule[] => {
    if (review) return mode === "ask" ? row.reviewAsk : row.needsReview;
    return mode === "ask" ? row.ask : row.allow;
  };
  const reviewing = confirming?.review === true;
  const mode = confirming?.mode ?? "allow";
  const rules = rulesFor(reviewing, mode);
  const dropped = !reviewing && mode === "ask" ? row.switchedOff : [];
  const commit = (next: ToolRule[], names: string[]) => (names.length ? save(next, `Switched off because ${switchedText(names)}`) : save(next));
  const confirm = (review: boolean, next: "allow" | "ask") => setConfirming({ review, mode: next, hashes: JSON.stringify(rulesFor(review, next)) });
  const choose = (next: ToolRule[]) => {
    const on = next.find((r) => r.mode !== "off");
    if (on && (row.warning || (on.mode === "ask" && row.switchedOff.length))) return confirm(false, on.mode === "ask" ? "ask" : "allow");
    setConfirming(null);
    save(next);
  };
  const verb = mode === "ask" ? "ask first for" : "allow";
  return (
    <Item>
      <span className="min-w-0 flex-[1_1_12rem]">
        {row.label} {chip ? <Chip tone={chip.tone}>{chip.text}</Chip> : null}
        {tools.some((t) => t.pending && row.members.some((m) => m.name === t.name)) ? PENDING : null}
        <span className={`block ${HINT}`}>{row.reads}</span>
        {row.warning ? <span className="block text-xs font-medium">Warning: {row.warning}</span> : null}
        {note ? <span className="block text-xs">{note}</span> : null}
      </span>
      <Choice
        name={row.label}
        pressed={row.state === "allowed" ? "allow" : row.state === "off" || row.state === "ask" ? row.state : null}
        allow={row.allow}
        ask={row.ask}
        off={row.off}
        disabled={disabled}
        save={choose}
      />
      {changed.length ? (
        <div className="flex w-full flex-col items-start gap-1 text-xs">
          <span className="[overflow-wrap:anywhere]">{changed.map(visible).join(", ")}</span>
          {row.wasAsk.length ? <span className="[overflow-wrap:anywhere]">Was Ask first before: {row.wasAsk.map(visible).join(", ")}</span> : null}
          <span className="flex flex-wrap gap-2">
            <ReviewButtons askFirst={row.wasAsk.length > 0} disabled={disabled} review={(m) => confirm(true, m)} />
          </span>
        </div>
      ) : null}
      {confirming && rules.length && confirming.hashes === JSON.stringify(rules) ? (
        <Confirm
          text={[
            row.warning,
            reviewing ? "These tools are not the ones you chose before." : "",
            dropped.length ? `Will be switched off because ${switchedText(dropped)}` : "",
          ]
            .filter(Boolean)
            .join(" ")}
          names={reviewing ? tools.filter((t) => changed.includes(t.name)) : []}
          label={reviewing ? `Confirm: ${verb} ${changed.length} changed` : `Confirm: ${verb} ${row.label}`}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            commit(rules, dropped);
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
              <code>{visible(m.name)}</code>:{" "}
              {memberText(
                m.status,
                tools.find((t) => t.name === m.name),
              )}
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

export function ToolItem({
  tool,
  label,
  locked,
  noAllow,
  disabled,
  save,
}: {
  tool: ConnectionTool;
  label?: string;
  locked?: string;
  noAllow?: string | undefined;
  disabled: boolean;
  save: Save;
}): ReactNode {
  const [more, setMore] = useState(false);
  const [reviewing, setReviewing] = useState<{ hash: string; mode: "allow" | "ask" } | null>(null);
  const chip = chipOf(tool);
  const status = shownStatus(tool);
  const description = locked ? "" : (tool.description ?? "");
  const shown = visible(description);
  const rulesFor = (mode: "allow" | "ask"): ToolRule[] =>
    !locked && tool.hash && tool.status !== "blocked" && tool.status !== "unavailable" ? [{ tool: tool.name, mode, hash: tool.hash }] : [];
  const allow = noAllow ? [] : rulesFor("allow");
  const ask = rulesFor("ask");
  const changed = tool.status === "changed";
  return (
    <Item>
      <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">
        <bdi>{label ?? visible(tool.name)}</bdi> {chip ? <Chip tone={chip.tone}>{chip.text}</Chip> : null} {tool.pending ? PENDING : null}
        {description ? (
          <span className={`whitespace-pre-wrap ${HINT} ${more ? "block" : "line-clamp-2"}`}>
            <bdi>{shown}</bdi>
          </span>
        ) : null}
        {shown.length > 40 || shown.includes("\n") ? (
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="min-h-11 text-xs underline md:min-h-6">
            {more ? "Show less" : "Show all"}
          </button>
        ) : null}
        {(locked ?? noAllow) ? <span className="block text-xs">{locked ?? noAllow}</span> : null}
        {changed && !locked ? (
          <span className="block text-xs">
            This is not the tool you chose before. {tool.mode === "ask" ? "It was Ask first before. " : ""}Read it, then choose again.
          </span>
        ) : null}
      </span>
      <Choice
        name={label ?? visible(tool.name)}
        pressed={status === "allowed" ? "allow" : status === "ask" ? "ask" : "off"}
        allow={changed ? [] : allow}
        ask={changed ? [] : ask}
        off={[{ tool: tool.name, mode: "off" }]}
        disabled={disabled}
        save={(rules) => {
          setReviewing(null);
          save(rules);
        }}
      />
      {changed && ask.length ? (
        <div className="flex w-full flex-wrap gap-2">
          <ReviewButtons
            askFirst={tool.mode === "ask"}
            only={noAllow ? "ask" : undefined}
            disabled={disabled}
            review={(mode) => setReviewing({ hash: tool.hash!, mode })}
          />
        </div>
      ) : null}
      {changed && reviewing !== null && reviewing.hash === tool.hash ? (
        <Confirm
          text={
            <span className="block whitespace-pre-wrap [overflow-wrap:anywhere]">
              <bdi>{visible(description) || "The service gives no description."}</bdi>
            </span>
          }
          names={[{ name: tool.name }]}
          label={`Confirm: ${reviewing.mode === "ask" ? "ask first for" : "allow"} ${visible(tool.name)}`}
          onCancel={() => setReviewing(null)}
          onConfirm={() => {
            setReviewing(null);
            save(rulesFor(reviewing.mode));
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

const ASK_WAITS = (
  <p className={HINT}>Giving a tool more access starts once you confirm it on the computer. Going from Allow to Ask first needs no confirmation.</p>
);

export function Tools({
  service,
  tools,
  disabled,
  held = false,
  save,
}: {
  service: ConnectionKind;
  tools: ConnectionTool[];
  disabled: boolean;
  held?: boolean;
  save: Save;
}): ReactNode {
  const [search, setSearch] = useState("");
  if (service === "posthog")
    return (
      <>
        {held ? ASK_WAITS : null}
        <PostHogRows tools={tools} disabled={disabled} save={save} />
      </>
    );
  const needle = search.trim().toLowerCase();
  const found = needle ? tools.filter((t) => `${t.name}\n${t.description ?? ""}`.toLowerCase().includes(needle)) : tools;
  return (
    <div className="flex flex-col gap-2">
      <p className={HINT}>The service says this about itself. It is not proof.</p>
      {held ? ASK_WAITS : null}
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
