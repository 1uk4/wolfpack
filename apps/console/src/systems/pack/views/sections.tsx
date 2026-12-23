"use client";
import { Copy, KeyRound, Plus, RefreshCw } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { seal, supportsX25519 } from "@wolfpack/client/browser";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, Filters, List, Row, StateBlock } from "../../../shared/ui/page";
import { NewWolfForm } from "./new-wolf";
import { SettingsGoRow, SettingsGroup } from "../../../shared/ui/settings-rows";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { wolfColorOf, wolfColorStyle } from "../../../shared/wolf-color";
import { useFramePresence, useFrameThreads } from "../../../shared/shell/frame-data";
import { useHashQuery } from "../../../shared/shell/route-seam";

import { hashRoute } from "../../../shared/manifest";
import {
  type MachineKeyList,
  useRunUpdate,
  useAcknowledgeKey,
  useCreateWorkspace,
  useDeleteWorkspace,
  useUpdateWorkspace,
  useWorkspaces,
  useDevices,
  useUpdatesView,
  useHealth,
  useMachineKeys,
  useAddMachine,
  useMachines,
  useMintPairingCode,
  useRestartMachine,
  useRestartWolf,
  useRetireWolf,
  useRevokeDevice,
  useSendKey,
  useWolf,
  useWolves,
} from "../hooks";

import { InstructionsPanel } from "./instructions";
import { MachineCards } from "./machines";
import { Notice } from "./notice";
import { refusalText } from "../../../shared/app/refusal";
import { healthTone, guessHubAddress, installHubUrl, installLine, linkTone, pairingLink, type MachineRow, type WolfRowView } from "../model";

export function MachinesSection({ updatePollMs }: { updatePollMs?: number } = {}): ReactNode {
  const q = useMachines();
  return (
    <>
      <AddMachine />
      <QueryView load={loadOf(q)} loadingText="Loading machines…" onRetry={q.refresh}>
        {(d) => <MachineList machines={d.machines} updatePollMs={updatePollMs} />}
      </QueryView>
    </>
  );
}

/** A plain failure line: a response that does not match the schema is the hub and console disagreeing, not something to read out in full. */
function addFailure(e: unknown): string {
  const raw = refusalText(e);
  const short = /schema|does not match|zod/i.test(raw) ? "the hub answered in a form this console does not understand" : raw.replace(/\s+/g, " ").slice(0, 140);
  return `Couldn't add the machine: ${short}`;
}

/** localStorage can throw (private mode, blocked storage): a failure means nothing is remembered. */
function store<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

const HUB_ADDRESS_KEY = "wolfpack:install-hub-address";

function AddMachine(): ReactNode {
  const writes = useWritesEnabled();
  const add = useNoticed(useAddMachine(), addFailure);
  const [name, setName] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [address, setAddress] = useState("");
  const hub = installHubUrl(address);
  const line = code && "url" in hub ? installLine(hub.url, code) : null;
  const edit = (v: string) => {
    setAddress(v);
    const r = installHubUrl(v.trim());
    if ("url" in r) store(() => window.localStorage?.setItem(HUB_ADDRESS_KEY, r.url));
  };
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name);
  const submit = () => {
    setCode(null);
    setCopied(false);
    setCopyFailed(false);
    void add.run({ name }, `Machine ${name} added. It shows offline until it pairs.`, (r) => {
      setAddress(guessHubAddress(store(() => window.localStorage?.getItem(HUB_ADDRESS_KEY)) ?? null, window.location.origin));
      setCode(r.code);
    });
  };
  const copy = (text: string) => {
    setCopyFailed(false);
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(() => setCopied(true))
      .catch(() => setCopyFailed(true));
  };
  return (
    <div data-testid="add-machine" className="mb-4 flex flex-col gap-2">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !add.busy) submit();
        }}
      >
        <input
          aria-label="Machine name"
          placeholder="Machine name"
          value={name}
          onChange={(e) => setName(e.target.value.trim())}
          onInput={(e) => setName((e.target as HTMLInputElement).value.trim())}
          className="min-h-11 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm"
        />
        <Button type="submit" disabled={!writes || add.busy || !valid}>
          <Plus aria-hidden="true" className="size-4" /> Add machine
        </Button>
      </form>
      <Notice notice={add.notice} />
      {code ? (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Hub address
            <input
              aria-label="Hub address"
              placeholder="https://hub.example.com"
              value={address}
              onChange={(e) => edit(e.target.value)}
              onInput={(e) => edit((e.target as HTMLInputElement).value)}
              className="min-h-11 rounded-md border border-border bg-background px-3 text-sm text-foreground"
            />
          </label>
          {line ? (
            <>
              <code className="block break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">{line}</code>
              <div className="flex gap-2">
                <Button onClick={() => copy(line)}>
                  <Copy aria-hidden="true" className="size-4" /> {copied ? "Copied" : "Copy command"}
                </Button>
                <Button onClick={() => setCode(null)}>Done</Button>
              </div>
              {copyFailed ? (
                <p role="alert" className="text-xs text-destructive">
                  Could not copy. Select the command and copy it by hand.
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Run this on the new machine. If it can&apos;t reach the hub, put the machine on your Tailscale network first.
              </p>
            </>
          ) : (
            <>
              {address.trim() === "" ? (
                <p className="text-xs text-muted-foreground">Enter the address the new machine reaches the hub at.</p>
              ) : (
                <p role="alert" className="text-xs text-destructive">
                  {"problem" in hub ? hub.problem : ""}
                </p>
              )}
              <div>
                <Button onClick={() => setCode(null)}>Done</Button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function MachineList({ machines, updatePollMs }: { machines: MachineRow[]; updatePollMs?: number }): ReactNode {
  const writes = useWritesEnabled();
  const update = useNoticed(useRunUpdate());
  const arrival = useHashQuery().get("update");
  const handled = useRef<string | null>(null);
  const updates = loadOf(useUpdatesView());
  const health = useHealth().data;
  // Arrival from the sidebar notice: ?update=<machine>:<component>,<component>. Starts each update once on an online machine of this pack, then clears the parameter.
  useEffect(() => {
    if (!arrival || handled.current === arrival || !writes || updates.status === "loading" || updates.status === "idle") return;
    handled.current = arrival;
    const [machine = "", list = ""] = arrival.split(":");
    const target = machines.find((m) => m.id === machine);
    // Only when the machine really has something behind (as the old check did); a stale link starts nothing.
    const behind = updates.status === "ready" && updates.data.components.some((c) => c.machine === machine && c.available !== null);
    if (target && target.link === "online" && behind)
      for (const component of list.split(",").filter(Boolean)) void update.run({ machine, component }, `Update of ${component} started on ${machine}.`);
    // Replace the entry (no extra back step), then bring the machine's row into view.
    window.history.replaceState(null, "", hashRoute("/pack", { section: "machines", machine }));
    window.dispatchEvent(new window.Event("hashchange"));
  }, [arrival, machines, writes, update, updates]);
  const focus = useHashQuery().get("machine");
  useEffect(() => {
    if (focus) document.getElementById(`machine-${focus}`)?.scrollIntoView?.({ block: "center" });
  }, [focus, machines]);
  if (machines.length === 0) return <StateBlock kind="empty" text="No machines in this pack yet." />;
  return (
    <>
      <Notice notice={update.notice} />
      <MachineCards
        pollMs={updatePollMs}
        machines={machines}
        health={health}
        updates={updates.status === "ready" ? updates.data.components : []}
        focus={focus}
        update={update}
      />
    </>
  );
}

export function WolvesSection({ embedded = false }: { embedded?: boolean } = {}): ReactNode {
  const q = useWolves();
  return (
    <QueryView load={loadOf(q)} loadingText="Loading wolves…" onRetry={q.refresh}>
      {(d) => (embedded ? <SettingsWolfList wolves={d.wolves} /> : <WolfList wolves={d.wolves} etag={d.etag} />)}
    </QueryView>
  );
}

/** The wolves as a Settings group: a small toolbar (Show retired, Machine) above inset rows that open the wolf's page inside Settings. Restart and Retire live on that page. */
function SettingsWolfList({ wolves }: { wolves: WolfRowView[] }): ReactNode {
  const [showRetired, setShowRetired] = useState(false);
  const [machine, setMachine] = useState("");
  const machines = [...new Set(wolves.map((w) => w.machine))].sort();
  const shown = wolves.filter((w) => (showRetired || !w.retired) && (machine === "" || w.machine === machine));
  return (
    <>
      <NewWolfForm />
      <div className="mb-5 flex flex-wrap items-center gap-x-4 text-sm">
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-4" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />
          Show retired
        </label>
        <label className="flex min-h-11 items-center gap-2 text-muted-foreground">
          Machine
          <select
            aria-label="Machine"
            className="min-h-8 rounded-lg border border-border bg-card px-2 text-sm text-foreground"
            value={machine}
            onChange={(e) => setMachine(e.target.value)}
          >
            <option value="">All</option>
            {machines.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      </div>
      {shown.length === 0 ? (
        <StateBlock kind="empty" text="No wolves match." />
      ) : (
        <SettingsGroup>
          {shown.map((w) => (
            <SettingsWolfRow key={w.name} w={w} />
          ))}
        </SettingsGroup>
      )}
    </>
  );
}

function SettingsWolfRow({ w }: { w: WolfRowView }): ReactNode {
  const q = useWolf(w.name);
  const presence = useFramePresence().load;
  // The switcher pills read the colour from the presence roster; read it from there first so both surfaces take the same input.
  const rosterColor = presence.status === "ready" ? presence.data.find((p) => p.name === w.name)?.color : undefined;
  const configured = rosterColor ?? (q.data ? (q.data.wolf.persona as { color?: string } | undefined)?.color : undefined);
  const threads = useFrameThreads().load;
  const key = wolfColorOf({ name: w.name, color: configured }, threads.status === "ready" ? threads.data.filter((t) => t.wolf === w.name) : undefined);
  return (
    <SettingsGoRow
      href={hashRoute("/settings", { page: "wolves", wolf: w.name })}
      detail={
        <>
          <span className="text-xs">on {w.machine}</span>
          <Chip tone={w.retired ? "idle" : w.state === "online" ? "ok" : "bad"}>{w.retired ? "retired" : w.state}</Chip>
        </>
      }
    >
      <span style={{ ...wolfColorStyle(key), color: "var(--wolf-accent)" }} className="inline-flex">
        <WolfpackMark className="size-[18px]" />
      </span>
      {w.name}
    </SettingsGoRow>
  );
}

function WolfList({ wolves, etag }: { wolves: WolfRowView[]; etag: string }): ReactNode {
  const writes = useWritesEnabled();
  const restart = useNoticed(useRestartWolf());
  const retire = useNoticed(useRetireWolf());
  const busy = restart.busy || retire.busy;
  const notice = retire.notice ?? restart.notice;
  const [showRetired, setShowRetired] = useState(false);
  const [machine, setMachine] = useState("");
  const machines = [...new Set(wolves.map((w) => w.machine))].sort();
  const shown = wolves.filter((w) => (showRetired || !w.retired) && (machine === "" || w.machine === machine));
  return (
    <>
      <Filters active={(showRetired ? 1 : 0) + (machine ? 1 : 0)}>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />
          Show retired
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          Machine
          <select className="min-h-11 rounded-md border border-border bg-transparent px-2" value={machine} onChange={(e) => setMachine(e.target.value)}>
            <option value="">All</option>
            {machines.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      </Filters>
      <Notice notice={notice} />
      {shown.length === 0 ? (
        <StateBlock kind="empty" text="No wolves match." />
      ) : (
        <SettingsGroup>
          <List label="Wolves">
            {shown.map((w) => (
              <Row
                key={w.name}
                title={w.name}
                detail={`on ${w.machine}`}
                status={<Chip tone={w.retired ? "idle" : w.state === "online" ? "ok" : "bad"}>{w.retired ? "retired" : w.state}</Chip>}
              >
                <a href={hashRoute("/pack", { section: "wolves", wolf: w.name })} className="inline-flex min-h-11 items-center px-2 text-sm underline">
                  Open
                </a>
                {!w.retired && (
                  <>
                    <Button disabled={!writes || busy || w.state !== "online"} onClick={() => restart.run({ name: w.name }, `Restart sent to ${w.name}.`)}>
                      <RefreshCw aria-hidden="true" className="size-4" /> Restart
                    </Button>
                    <ConfirmButton label="Retire" disabled={!writes || busy} onConfirm={() => retire.run({ name: w.name, etag }, `${w.name} retired.`)} />
                  </>
                )}
              </Row>
            ))}
          </List>
        </SettingsGroup>
      )}
    </>
  );
}

/** Domains are the hub's workspaces: list, add, edit the label and delete (the hub answers 409 while a wolf subscribes, and its message is shown as it is). */
export function DomainsSection(): ReactNode {
  const q = useWorkspaces();
  const writes = useWritesEnabled();
  const create = useNoticed(useCreateWorkspace());
  const update = useNoticed(useUpdateWorkspace());
  const del = useNoticed(useDeleteWorkspace(), (e) => e.message);
  const name = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [rules, setRules] = useState<string | null>(null);
  const label = useRef<HTMLInputElement | null>(null);
  const field = "min-h-9 rounded-md border border-border bg-transparent px-2";
  return (
    <QueryView load={loadOf(q)} loadingText="Loading domains…" onRetry={q.refresh}>
      {(rows) => (
        <>
          <Notice notice={del.notice ?? update.notice ?? create.notice} />
          <form
            className="mb-4 flex flex-wrap items-center gap-2 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              const v = name.current?.value.trim() ?? "";
              if (v)
                void create.run({ name: v }, `Domain ${v} added.`, () => {
                  if (name.current) name.current.value = "";
                });
            }}
          >
            <input aria-label="Domain name" placeholder="New domain name" className={field} ref={name} />
            <Button type="submit" disabled={!writes || create.busy}>
              Add domain
            </Button>
          </form>
          <SettingsGroup>
            <List label="Domains">
              {rows.map((w) => (
                <Fragment key={w.id}>
                  <Row title={w.label ?? w.name} detail={w.label ? w.name : w.description}>
                    {editing === w.id ? (
                      <>
                        <input aria-label={`${w.name} label`} defaultValue={w.label ?? ""} className={field} ref={label} />
                        <Button
                          disabled={!writes || update.busy}
                          onClick={() =>
                            void update.run({ id: w.id, label: label.current?.value.trim() ?? "" }, `Domain ${w.name} saved.`, () => setEditing(null))
                          }
                        >
                          Save
                        </Button>
                      </>
                    ) : (
                      <Button disabled={!writes} onClick={() => setEditing(w.id)}>
                        Edit
                      </Button>
                    )}
                    <Button label={`Instructions of ${w.name}`} onClick={() => setRules(rules === w.id ? null : w.id)}>
                      {rules === w.id ? "Hide instructions" : "Instructions"}
                    </Button>
                    <ConfirmButton
                      label={`Delete ${w.name}`}
                      disabled={!writes || del.busy}
                      onConfirm={() => void del.run({ id: w.id }, `Domain ${w.name} deleted.`)}
                    />
                  </Row>
                  {rules === w.id ? (
                    <li className="list-none">
                      <InstructionsPanel workspace={w.id} />
                    </li>
                  ) : null}
                </Fragment>
              ))}
            </List>
          </SettingsGroup>
          <p className="mx-1 pt-2 text-xs text-muted-foreground">
            Which wolves read a domain is set in each wolf's settings. Deleting a domain keeps its knowledge files.
          </p>
        </>
      )}
    </QueryView>
  );
}

/** This device: appearance and keyboard live on the Settings page; the Mac app groups need the desktop bridge. */
export function ThisDeviceSection(): ReactNode {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>Appearance and keyboard are stored on this device and live in Settings.</p>
      <a href="#/settings" className="inline-flex min-h-11 w-fit items-center rounded-md border border-border px-3 hover:bg-foreground/10">
        Open Settings
      </a>
    </div>
  );
}

export { HealthSection } from "./machines";
