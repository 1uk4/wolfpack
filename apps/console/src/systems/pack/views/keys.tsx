"use client";
// The Pack Keys section (work-wolfpack-6HekjhV, PK-07): a grid of providers by machine, an add-a-provider picker and an editor that seals the pasted key in the
// browser to each machine's public key. The console never sees a key; only `checkKeyShape` runs here, the provider check runs on the machine.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { checkKeyShape } from "@wolfpack/client/browser";
import { seal, supportsX25519 } from "@wolfpack/client/browser";
import { useWritesEnabled } from "../../../shared/app/app";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { loadOf } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
import { Button, StateBlock } from "../../../shared/ui/page";
import { useAckKeyChange, useKeyMachines, useSendKeyCommand } from "../hooks";
import {
  apiWolves,
  buildGrid,
  CHANGED_TEXT,
  cellText,
  NO_KEYS_TEXT,
  outcomeText,
  pickerOptions,
  whyNotTarget,
  type CommandResult,
  type GridGroup,
  type KeyMachine,
} from "../model/keys";

const X25519_MISSING =
  "This browser can't seal keys (it lacks X25519 in WebCrypto), so keys can't be edited here. Use a current Chrome, Edge, Safari or Firefox.";
const tone = (c: GridGroup["rows"][number]["cells"][number]): string =>
  c.missing ? "text-destructive" : c.state === "unknown" || c.state === "subscription" ? "text-muted-foreground" : "";

/** One calm line of a server refusal: the first line, never JSON or a route. */
const oneLine = (m: string): string => {
  const t = (m.split("\n")[0] ?? "").trim();
  return !t || /^[{[]|\/v1\//.test(t) ? "Not saved. Try again." : t.slice(0, 140);
};

type Outcome = { state: "sending" } | { state: "done"; result: CommandResult };
type Editing = { slot: string; name: string; hostId?: string };

export function KeysSection(): ReactNode {
  const q = useKeyMachines();
  return (
    <QueryView load={loadOf(q)} loadingText="Loading keys…" onRetry={q.refresh}>
      {(machines) => (machines.length === 0 ? <StateBlock kind="empty" text="No machines have reported yet." /> : <KeysView machines={machines} />)}
    </QueryView>
  );
}

function KeysView({ machines }: { machines: KeyMachine[] }): ReactNode {
  const writes = useWritesEnabled();
  const ack = useAckKeyChange();
  const [ackError, setAckError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [picker, setPicker] = useState(false);
  const grid = buildGrid(machines);
  // Deep link `&machine=<name>`: that machine's column is marked and scrolled into view.
  const focusName = useHashQuery().get("machine");
  const focused = focusName ? machines.find((m) => m.machine === focusName || m.hostId === focusName)?.hostId : undefined;
  const root = useRef<HTMLDivElement>(null);
  const wantsKeys = useHashQuery().get("section") === "keys";
  // KeysView mounts only after the machines load, so this runs once the grid exists. Only scroller elements move (never window or the layout).
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const scrolls = (n: HTMLElement, axis: "x" | "y"): boolean => {
      const o = axis === "y" ? getComputedStyle(n).overflowY : getComputedStyle(n).overflowX;
      return o === "auto" || o === "scroll";
    };
    let pane: HTMLElement | null = el.parentElement;
    while (pane && !scrolls(pane, "y")) pane = pane.parentElement;
    if (wantsKeys && pane) pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8;
    // The desktop header and the phone row both carry the marker: take the one that is on screen.
    const cols = focused ? [...el.querySelectorAll<HTMLElement>(`[data-focus-machine="${typeof CSS === "undefined" ? focused : CSS.escape(focused)}"]`)] : [];
    const col = cols.find((c) => c.offsetParent !== null && c.getBoundingClientRect().width > 0) ?? cols[0] ?? null;
    let box: HTMLElement | null = col?.parentElement ?? null;
    while (box && box !== pane && !scrolls(box, "x")) box = box.parentElement;
    if (col && box && box !== pane) box.scrollLeft += col.getBoundingClientRect().left - box.getBoundingClientRect().left - 8;
  }, [wantsKeys, focused]);
  const mark = (hostId: string): string => (hostId === focused ? "bg-primary/15 ring-1 ring-inset ring-primary" : "");
  const options = pickerOptions(grid);
  const acknowledge = async (m: KeyMachine) => {
    setAckError(null);
    const r = await ack.run({ machine: m.hostId, fingerprint: m.fingerprint ?? "" });
    if (!r.ok) setAckError(r.error.message || "Not saved.");
  };
  return (
    <div ref={root} data-testid="pack-keys" className="flex flex-col gap-6 text-sm">
      <div>
        <h3 className="text-base font-semibold">Keys</h3>
        <p className="text-muted-foreground">API keys each machine&apos;s wolves use; sealed to the machine.</p>
      </div>
      {ackError ? (
        <p data-testid="keys-ack-error" role="alert" className="text-destructive">
          {oneLine(ackError)}
        </p>
      ) : null}
      {machines
        .filter((m) => m.keyChanged)
        .map((m) => (
          <p
            key={m.hostId}
            data-testid={`keys-changed-${m.hostId}`}
            className="flex min-h-[42px] flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2"
          >
            <span>
              {m.machine}&apos;s key changed (now {m.fingerprint}). Check it&apos;s the same machine before sending keys.
            </span>
            <Button disabled={!writes || ack.busy} onClick={() => void acknowledge(m)}>
              It&apos;s expected
            </Button>
          </p>
        ))}
      <div data-testid="keys-list" className="flex flex-col gap-6 md:hidden">
        {grid.map((g) => (
          <section key={g.capability} data-testid={`keys-list-group-${g.capability}`}>
            <SettingsGroup title={g.label}>
              {g.rows.map((r) => (
                <div key={r.slot} data-testid={`keys-card-${g.capability}-${r.slot}`} className="border-t border-border first:border-t-0">
                  <button
                    type="button"
                    data-testid={`keys-name-${g.capability}-${r.slot}`}
                    onClick={() => setEditing({ slot: r.slot, name: r.name })}
                    className="flex min-h-11 w-full items-center px-3.5 py-2 text-left text-sm font-medium hover:bg-accent"
                  >
                    {r.name}
                  </button>
                  <ul className="divide-y divide-border">
                    {r.cells.map((c) => {
                      const why = whyNotTarget(machines.find((x) => x.hostId === c.hostId));
                      const rowClass = "flex min-h-[42px] w-full items-center justify-between gap-3 px-3.5 py-2 text-left";
                      const body = (
                        <>
                          <span className="min-w-0 truncate font-medium">{c.hostId}</span>
                          <span className="flex min-w-0 flex-col items-end text-right">
                            <span data-testid={`keys-state-${g.capability}-${r.slot}-${c.hostId}`} className={`min-w-0 break-words ${tone(c)}`}>
                              {cellText(c)}
                            </span>
                            {why ? (
                              <span
                                data-testid={`keys-why-${g.capability}-${r.slot}-${c.hostId}`}
                                className="min-w-0 break-words text-xs text-muted-foreground"
                              >
                                {why}
                              </span>
                            ) : null}
                            {c.note ? (
                              <span
                                data-testid={`keys-note-${g.capability}-${r.slot}-${c.hostId}`}
                                className="min-w-0 break-words text-xs text-muted-foreground"
                              >
                                {c.note}
                              </span>
                            ) : null}
                          </span>
                        </>
                      );
                      return (
                        <li key={c.hostId} {...(c.hostId === focused ? { "data-focus-machine": c.hostId } : {})} className={mark(c.hostId)}>
                          {why === null ? (
                            <button
                              type="button"
                              data-testid={`keys-row-${g.capability}-${r.slot}-${c.hostId}`}
                              onClick={() => setEditing({ slot: r.slot, name: r.name, hostId: c.hostId })}
                              className={`${rowClass} hover:bg-foreground/10`}
                            >
                              {body}
                            </button>
                          ) : (
                            <div data-testid={`keys-row-${g.capability}-${r.slot}-${c.hostId}`} className={rowClass}>
                              {body}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </SettingsGroup>
          </section>
        ))}
      </div>
      <div className="hidden md:block">
        <SettingsGroup>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className="px-3.5 py-2 text-left font-normal text-muted-foreground">
                  <span className="sr-only">Key</span>
                </th>
                {machines.map((m) => (
                  <th
                    key={m.hostId}
                    data-focus-machine={m.hostId === focused ? m.hostId : undefined}
                    className={`px-3.5 py-2 text-left font-medium ${mark(m.hostId)}`}
                  >
                    {m.machine}
                  </th>
                ))}
              </tr>
            </thead>
            {grid.map((g) => (
              <tbody key={g.capability} data-testid={`keys-group-${g.capability}`}>
                <tr>
                  <td colSpan={machines.length + 1} className="px-3.5 pt-3 text-xs uppercase tracking-wide text-muted-foreground">
                    {g.label}
                  </td>
                </tr>
                {g.rows.map((r) => (
                  <tr key={r.slot} className="border-t border-border">
                    <td className="px-3.5 py-1">
                      <button type="button" className="min-h-9 underline-offset-2 hover:underline" onClick={() => setEditing({ slot: r.slot, name: r.name })}>
                        {r.name}
                      </button>
                    </td>
                    {r.cells.map((c) => (
                      <td
                        key={c.hostId}
                        data-testid={`keys-cell-${g.capability}-${r.slot}-${c.hostId}`}
                        title={c.note}
                        className={`px-3.5 py-2 ${tone(c)} ${mark(c.hostId)}`}
                      >
                        {cellText(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </SettingsGroup>
      </div>
      <div>
        <Button onClick={() => setPicker((p) => !p)}>+ Add a provider key</Button>
        {picker ? (
          <div data-testid="keys-picker" className="mt-2 rounded-xl border border-border bg-card p-3.5">
            {options.length === 0 ? <p className="text-muted-foreground">Every provider is already in the grid.</p> : null}
            {options.map((o) => (
              <div key={o.capability}>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{o.label}</p>
                {o.providers.map((p) => (
                  <button
                    key={p.slot}
                    type="button"
                    className="block min-h-11 w-full text-left hover:underline"
                    onClick={() => {
                      setEditing({ slot: p.slot, name: p.name });
                      setPicker(false);
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {!writes ? <p className="text-muted-foreground">Offline: keys can only be sent while the hub is reachable.</p> : null}
      {editing ? <KeyEditor key={`${editing.slot}/${editing.hostId ?? ""}`} editing={editing} machines={machines} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function KeyEditor({ editing, machines, onClose }: { editing: Editing; machines: KeyMachine[]; onClose: () => void }): ReactNode {
  const { slot, name } = editing;
  const writes = useWritesEnabled();
  const send = useSendKeyCommand();
  // A machine whose key changed is never sealed to until the owner accepts the new key.
  const targets = machines.filter((m) => m.canSetKeys && m.pubkey && !m.keyChanged);
  const [value, setValue] = useState("");
  const [picked, setPicked] = useState<string[]>(() =>
    editing.hostId && targets.some((m) => m.hostId === editing.hostId) ? [editing.hostId] : targets.map((m) => m.hostId),
  );
  const [out, setOut] = useState<Record<string, Outcome>>({});
  const [sealable, setSealable] = useState<boolean | null>(null);
  useEffect(() => {
    void supportsX25519().then(setSealable, () => setSealable(false));
  }, []);
  const shape = value ? checkKeyShape(slot, value) : null;
  const busy = Object.values(out).some((o) => o.state === "sending");
  // Only the Anthropic key reaches wolves, and only API-key wolves.
  const restarting = slot === "anthropic" ? machines.filter((m) => picked.includes(m.hostId)).flatMap((m) => apiWolves(m).map((w) => ({ w, m }))) : [];
  const midReply = restarting.filter(({ w, m }) => (m.midReply ?? []).includes(w)).map(({ w, m }) => `${w} on ${m.machine}`);

  const sendTo = async (m: KeyMachine, action: "set" | "remove") => {
    if (action === "set" && m.keyChanged) return;
    setOut((o) => ({ ...o, [m.hostId]: { state: "sending" } }));
    const secret = value.trim();
    const build = async () => {
      if (action === "remove") return { kind: "key.remove" as const, args: { slot } };
      const id = `c-${globalThis.crypto.randomUUID()}`;
      const sealed = await seal(m.pubkey!, { hostId: m.hostId, cmdId: id, slot, key: secret, issuedAt: Date.now() });
      return { kind: "key.set" as const, args: { slot }, sealed, id };
    };
    const r = await send.run({ machine: m.hostId, build });
    const result: CommandResult = r.ok ? r.data : { id: "", ok: false, code: "internal", message: "Could not reach the console." };
    setOut((o) => ({ ...o, [m.hostId]: { state: "done", result } }));
    if (result.ok && action === "set") setValue(""); // the key does not linger in the field after it was sent
  };

  if (sealable === false) {
    return (
      <div data-testid="keys-editor" className="rounded-xl border border-border bg-card p-3.5 text-sm">
        <p data-testid="keys-no-x25519">{X25519_MISSING}</p>
        <div className="pt-2">
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    );
  }
  return (
    <div data-testid="keys-editor" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5 text-sm">
      <div className="flex items-center justify-between">
        <p className="font-medium">{name} key</p>
        <Button onClick={onClose}>Close</Button>
      </div>
      <input
        aria-label={`${name} key`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        className="min-h-9 w-full rounded-md border border-border bg-transparent px-2 font-mono text-base"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        // The test DOM (linkedom) does not run React onChange; onInput is what its input events reach.
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
        placeholder="Paste the key"
      />
      {shape && !shape.ok ? (
        <p data-testid="keys-shape" className="text-destructive">
          {shape.reason}
        </p>
      ) : shape ? (
        <p>Looks right. The machine checks it with {name} before saving.</p>
      ) : null}
      <p className="text-muted-foreground">Sealed in transit: the console and the hub can&apos;t read it on the way.</p>
      <ul className="flex flex-col gap-2">
        {machines.map((m) => {
          const o = out[m.hostId];
          const text = o?.state === "done" ? outcomeText(o.result, slot) : null;
          const can = m.canSetKeys && !!m.pubkey;
          const has = m.slots.find((s) => s.slot === slot)?.source === "pack";
          return (
            <li key={m.hostId} data-testid={`keys-target-${m.hostId}`} className="flex flex-wrap items-center gap-2">
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5"
                  disabled={!can || !!m.keyChanged}
                  checked={picked.includes(m.hostId)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.hostId] : p.filter((x) => x !== m.hostId)))}
                />
                {m.machine}
              </label>
              {!can ? <span className="text-muted-foreground">{NO_KEYS_TEXT}</span> : null}
              {m.keyChanged ? <span className="text-muted-foreground">{CHANGED_TEXT}</span> : null}
              {o?.state === "sending" ? <span className="text-muted-foreground">Sending…</span> : null}
              {text ? (
                <span
                  data-testid={`keys-result-${m.hostId}`}
                  role={text.tone === "bad" ? "alert" : "status"}
                  className={text.tone === "bad" ? "text-destructive" : text.tone === "unknown" ? "text-muted-foreground" : ""}
                >
                  {text.text}
                </span>
              ) : null}
              {o?.state === "done" && o.result.code === "timeout" ? (
                <Button disabled={!value || !writes} onClick={() => void sendTo(m, "set")}>
                  Retry
                </Button>
              ) : null}
              {has ? <Button disabled={busy || !writes} onClick={() => void sendTo(m, "remove")}>{`Remove from ${m.machine}`}</Button> : null}
              {has ? <span className="text-muted-foreground">If this machine&apos;s environment sets a key, it falls back to the environment key.</span> : null}
            </li>
          );
        })}
      </ul>
      {slot === "anthropic" ? (
        <p data-testid="keys-restarts" className="text-muted-foreground">
          {restarting.length
            ? `Saving restarts ${restarting.map(({ w, m }) => `${w} on ${m.machine}`).join(", ")}.`
            : "Saving restarts no wolves (subscription wolves never use this key)."}
        </p>
      ) : null}
      {midReply.length ? (
        <p data-testid="keys-midreply" className="text-destructive">
          Saving restarts the wolves that use this key. Mid-reply right now: {midReply.join(", ")}. They will be cut off.
        </p>
      ) : null}
      <div>
        <Button
          disabled={!writes || sealable === null || busy || !value || !shape?.ok || picked.length === 0}
          onClick={() => void Promise.all(machines.filter((m) => picked.includes(m.hostId)).map((m) => sendTo(m, "set")))}
        >
          {`Send sealed to ${picked.length} machine${picked.length === 1 ? "" : "s"}`}
        </Button>
      </div>
    </div>
  );
}
