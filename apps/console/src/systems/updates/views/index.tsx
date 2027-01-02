"use client";
import { UPDATE_NOTE_COMPONENTS } from "@wolfpack/protocol";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, PageHeader, Row, StateBlock } from "../../../shared/ui/page";
import { useMachineCommand, useNotes, useUpdates } from "../hooks";
import { canUpdateNow, rowTitle, type UpdateRow } from "../model";

const NO_NOTES = <p className="px-4 pb-3 text-sm text-neutral-500">There are no release notes for this version.</p>;

function Notes({ row }: { row: UpdateRow }): ReactNode {
  const component = row.name.split("/")[0]!;
  const released = (UPDATE_NOTE_COMPONENTS as readonly string[]).includes(component);
  const q = useNotes(released ? { component, version: row.available ?? "" } : null);
  if (!released) return NO_NOTES;
  return (
    <QueryView load={loadOf(q)} loadingText="Loading release notes…" onRetry={q.refresh}>
      {(n) =>
        n.status === "ok" ? (
          <div className="px-4 pb-3">
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-neutral-500/10 p-3 text-xs">{n.body}</pre>
            <a href={n.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm underline">
              Open on GitHub
            </a>
          </div>
        ) : n.status === "none" ? (
          NO_NOTES
        ) : (
          <p className="px-4 pb-3 text-sm text-neutral-500">
            The release notes could not be loaded right now.{" "}
            {n.url ? (
              <a href={n.url} target="_blank" rel="noreferrer" className="underline">
                Open the release page
              </a>
            ) : null}
          </p>
        )
      }
    </QueryView>
  );
}

function UpdateRows({ rows }: { rows: UpdateRow[] }): ReactNode {
  const writes = useWritesEnabled();
  const { busy, notice, run } = useNoticed(useMachineCommand());
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {notice ? (
        <p
          role={notice.ok ? "status" : "alert"}
          className={`px-4 pt-2 text-sm ${notice.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
        >
          {notice.text}
        </p>
      ) : null}
      <List label="Components">
        {rows.map((r) => {
          const key = `${r.name}@${r.machine ?? "hub"}`;
          const status = r.available ? <Chip tone="warn">v{r.available} available</Chip> : <Chip tone="ok">up to date</Chip>;
          const detail = [r.channel, r.current ? `v${r.current}` : "version unknown", r.state && r.state !== "idle" ? r.state : "", r.online ? "" : "offline"]
            .filter(Boolean)
            .join(" · ");
          return (
            <div key={key}>
              <Row title={rowTitle(r)} detail={detail} status={status}>
                {r.available ? (
                  <Button onClick={() => setOpen(open === key ? null : key)}>{open === key ? "Hide release notes" : "Release notes"}</Button>
                ) : null}
                {r.available && r.machine !== null ? (
                  <Button
                    disabled={!writes || busy || !canUpdateNow(r)}
                    title={canUpdateNow(r) ? undefined : "This machine cannot start an update from here."}
                    onClick={() =>
                      run({ machine: r.machine as string, body: { kind: "update.run", args: { component: r.name } } }, `Update started on ${r.machine}.`)
                    }
                  >
                    Update now
                  </Button>
                ) : null}
                {r.available && r.machine === null ? <span className="text-xs text-neutral-500">The hub is updated on its own host.</span> : null}
                {r.machine !== null && r.online && r.commands.includes("workerd.restart") ? (
                  <ConfirmButton
                    label="Restart workerd"
                    disabled={!writes || busy}
                    onConfirm={() => run({ machine: r.machine as string, body: { kind: "workerd.restart" } }, `Restart sent to ${r.machine}.`)}
                  />
                ) : null}
              </Row>
              {open === key && r.available ? <Notes row={r} /> : null}
            </div>
          );
        })}
      </List>
    </>
  );
}

/** The Updates page, a sub-page of Pack: what each part of the pack runs, what is newer, its release notes, and Update now / Restart per machine. */
export function UpdatesPage({ embedded = false }: { embedded?: boolean } = {}): ReactNode {
  const q = useUpdates();
  return (
    <section className="flex flex-col pb-6">
      {embedded ? null : (
        <PageHeader
          title="Updates"
          note={
            <a href="#/pack" className="underline">
              Back to Pack
            </a>
          }
        />
      )}
      <QueryView load={loadOf(q)} loadingText="Checking for updates…" onRetry={q.refresh}>
        {(d) => (
          <>
            {d.manifestError ? (
              <p role="status" className="px-4 pt-2 text-sm text-neutral-500">
                Could not check for newer releases ({d.manifestError}). Showing what is installed.
              </p>
            ) : null}
            {d.components.length === 0 ? <StateBlock kind="empty" text="Nothing to update." /> : <UpdateRows rows={d.components} />}
          </>
        )}
      </QueryView>
    </section>
  );
}
