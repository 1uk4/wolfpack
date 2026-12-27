"use client";
// The log of messages between wolves (`#/messages?wolf=&status=`). Read only: sending and declining happen where the owner is asked.
import { WOLF_MESSAGE_STATUSES, type WolfMessage } from "@wolfpack/protocol";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { relativeTime } from "../../../shared/activity-feed/feed";
import { hashRoute } from "../../../shared/manifest";
import { QueryView } from "../../../shared/query/query-view";
import { useFramePresence } from "../../../shared/shell/frame-data";
import { HeaderGroupSwitch } from "../../../shared/shell/group-tabs";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, List, StateBlock } from "../../../shared/ui/page";
import { EmptyState } from "../../../shared/ui/states";
import { MESSAGES_LIMIT, useLocalPack, useMessages } from "../hooks";
import { STATUS_LABELS, statusText } from "../model/message-status";

const field = "min-h-11 max-w-full rounded-md border border-border bg-background px-2 text-sm text-foreground md:min-h-9";

/** "just now", "12m ago", then the date once a day old. The full time stays in the title. */
function agoLabel(ts: number, now = Date.now()): string {
  if (now - ts >= 86_400_000) return new Date(ts).toLocaleDateString();
  const r = relativeTime(ts, now);
  return r === "now" ? "just now" : `${r} ago`;
}

export function MessagesPage() {
  const local = useLocalPack();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <HeaderGroupSwitch group="threads" current="messages" />
      {local ? <EmptyState title="No messages here." hint="Messages between wolves appear when this computer joins a hub." /> : <MessageLog />}
    </div>
  );
}

function MessageLog() {
  const query = useHashQuery();
  const wolf = query.get("wolf") || undefined;
  const asked = query.get("status");
  const status = WOLF_MESSAGE_STATUSES.find((s) => s === asked);
  const { load, reload } = useMessages(wolf, status);
  const presence = useFramePresence().load;
  const known = presence.status === "ready" ? presence.data.map((w) => w.name) : [];
  const listed = load.status === "ready" ? load.data.flatMap((m) => [m.from, m.to]) : [];
  const wolves = [...new Set([...known, ...listed, ...(wolf ? [wolf] : [])])].sort();
  const go = (next: { wolf?: string; status?: string }) =>
    goTo(hashRoute("/messages", { ...(next.wolf ? { wolf: next.wolf } : {}), ...(next.status ? { status: next.status } : {}) }));

  return (
    <section aria-label="Messages" className="min-h-0 flex-1 overflow-y-auto pb-6">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2">
        <select aria-label="Wolf" className={field} value={wolf ?? ""} onChange={(e) => go({ wolf: e.target.value, status })}>
          <option value="">All wolves</option>
          {wolves.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
        <select aria-label="Status" className={field} value={status ?? ""} onChange={(e) => go({ wolf, status: e.target.value })}>
          <option value="">Any status</option>
          {WOLF_MESSAGE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      <QueryView load={load} loadingText="Loading messages…" onRetry={reload}>
        {(messages) => {
          if (messages.length === 0 && (wolf || status))
            return (
              <div className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
                <p>No messages match these filters.</p>
                <Button onClick={() => go({})}>Clear filters</Button>
              </div>
            );
          if (messages.length === 0) return <StateBlock kind="empty" text="No messages between wolves yet." />;
          return (
            <>
              <List label="Messages between wolves">
                {messages.map((m) => (
                  <MessageRow key={m.id} m={m} />
                ))}
              </List>
              {messages.length >= MESSAGES_LIMIT ? (
                <p className="px-4 pt-2 text-xs text-muted-foreground">
                  {`Showing the newest ${MESSAGES_LIMIT}. ${wolf && status ? "Any older ones are not shown." : "Filter by wolf or status to look for any older ones."}`}
                </p>
              ) : null}
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

function MessageRow({ m }: { m: WolfMessage }) {
  const [open, setOpen] = useState(false);
  const ts = Date.parse(m.createdAt);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-start gap-2 px-4 py-2 text-left hover:bg-neutral-500/10"
      >
        <ChevronRight aria-hidden className={`mt-0.5 size-4 shrink-0 text-muted-foreground ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="min-w-0 font-medium break-words">
              {m.from} → {m.to}
            </span>
            <span className="text-xs text-muted-foreground">{statusText(m)}</span>
            <time dateTime={m.createdAt} title={new Date(ts).toLocaleString()} className="ml-auto shrink-0 text-xs text-muted-foreground">
              {agoLabel(ts)}
            </time>
          </span>
          {open ? null : <span className="block truncate text-sm text-muted-foreground">{m.text}</span>}
        </span>
      </button>
      {open ? (
        <div className="px-4 pb-3 pl-10 text-sm">
          <pre className="font-sans break-words whitespace-pre-wrap">{m.text}</pre>
          {m.status === "declined" ? <p className="mt-2 text-muted-foreground">Reason: {m.reason ?? "none given"}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
