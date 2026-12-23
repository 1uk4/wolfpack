"use client";
// The Keys section (work-wolfpack-HCuz3CM): one card per provider of the registry. On a hub the key is sealed in the browser to each picked machine's
// public key (the console never sees it past the field; only `checkKeyShape` runs here, the provider check runs on the machine). On a local pack
// (`wolfpack up`, no hub) the key goes to this computer's wolfd, which checks it with the provider and saves it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PROVIDERS, seal, supportsX25519, type Capability } from "@wolfpack/client/browser";
import { useWritesEnabled } from "../../../shared/app/app";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { loadOf } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, StateBlock } from "../../../shared/ui/page";
import { useAckKeyChange, useKeyMachines, useLocalKeys, useRemoveLocalKey, useSendKeyCommand, useSetKeyUses, useSetLocalKey } from "../hooks";
import { apiWolves, outcomeText, whyNotTarget, type CommandResult, type KeyMachine } from "../model/keys";
import { ProviderCard, type CardMachine, type CardProvider, type CardState } from "./provider-card";

const X25519_MISSING =
  "This browser can't seal keys (it lacks X25519 in WebCrypto), so keys can't be edited here. Use a current Chrome, Edge, Safari or Firefox.";

/** One calm line of a server refusal: the first line, never JSON or a route. */
const oneLine = (m: string): string => {
  const t = (m.split("\n")[0] ?? "").trim();
  return !t || /^[{[]|\/v1\//.test(t) ? "Not saved. Try again." : t.slice(0, 140);
};

const cardProviders: CardProvider[] = PROVIDERS.map((p) => ({
  id: p.id,
  name: p.name,
  slot: p.slots[0].id,
  keyUrl: p.keyUrl,
  capabilities: p.capabilities as readonly Capability[],
}));

type Outcome = { state: "sending" } | { state: "done"; result: CommandResult };

export function KeysSection(): ReactNode {
  const local = useLocalKeys();
  const hub = useKeyMachines();
  if (local.isLoading) return <StateBlock kind="loading" text="Loading keys…" />;
  if (local.data) return <LocalKeysView rows={local.data} />;
  return (
    <QueryView load={loadOf(hub)} loadingText="Loading keys…" onRetry={hub.refresh}>
      {(machines) => (machines.length === 0 ? <StateBlock kind="empty" text="No machines have reported yet." /> : <HubKeysView machines={machines} />)}
    </QueryView>
  );
}

/** One local provider card: the save goes to this computer's wolfd, which answers the provider's verdict. */
export function LocalProviderCard({ provider, set, headingLevel }: { provider: CardProvider; set: boolean; headingLevel?: "b" | "h1" }): ReactNode {
  const save = useSetLocalKey();
  const [state, setState] = useState<CardState>({ kind: "idle" });
  const { uses, set: setUse, error: useError } = useSetKeyUses(provider.id, provider.capabilities);
  const onSave = async (key: string) => {
    setState({ kind: "checking" });
    const r = await save.run({ slot: provider.slot, key });
    if (!r.ok) setState({ kind: "rejected", reason: oneLine(r.error.message) });
    else setState(r.data.ok ? { kind: "saved" } : { kind: "rejected", reason: oneLine(r.data.reason) });
  };
  return (
    <ProviderCard
      provider={provider}
      set={set}
      uses={uses}
      onUse={setUse}
      state={state}
      onSave={(k) => void onSave(k)}
      headingLevel={headingLevel ?? "b"}
      extra={
        useError ? (
          <p role="alert" className="text-destructive">
            {oneLine(useError)}
          </p>
        ) : null
      }
    />
  );
}

function LocalKeysView({ rows }: { rows: { slot: string; set: boolean }[] }): ReactNode {
  const remove = useRemoveLocalKey();
  return (
    <div data-testid="pack-keys" className="flex flex-col gap-3 text-sm">
      {cardProviders.map((p) => {
        const set = rows.some((r) => r.slot === p.slot && r.set);
        return (
          <div key={p.id} className="flex flex-col gap-1">
            <LocalProviderCard provider={p} set={set} />
            {set ? (
              <div>
                <Button disabled={remove.busy} onClick={() => void remove.run({ slot: p.slot })}>{`Remove the ${p.name} key`}</Button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The sealed key.set / key.remove flow to machines, with one outcome per machine. */
function useSealedSend(slot: string): {
  out: Record<string, Outcome>;
  busy: boolean;
  sendTo: (m: KeyMachine, action: "set" | "remove", value: string) => Promise<boolean>;
} {
  const send = useSendKeyCommand();
  const [out, setOut] = useState<Record<string, Outcome>>({});
  const busy = Object.values(out).some((o) => o.state === "sending");
  const sendTo = async (m: KeyMachine, action: "set" | "remove", value: string): Promise<boolean> => {
    if (action === "set" && m.keyChanged) return false;
    setOut((o) => ({ ...o, [m.hostId]: { state: "sending" } }));
    const build = async () => {
      if (action === "remove") return { kind: "key.remove" as const, args: { slot } };
      const id = `c-${globalThis.crypto.randomUUID()}`;
      const sealed = await seal(m.pubkey!, {
        hostId: m.hostId,
        cmdId: id,
        slot,
        key: value.trim(),
        issuedAt: Date.now(),
      });
      return { kind: "key.set" as const, args: { slot }, sealed, id };
    };
    const r = await send.run({ machine: m.hostId, build });
    const result: CommandResult = r.ok
      ? r.data
      : {
          id: "",
          ok: false,
          code: "internal",
          message: "Could not reach the console.",
        };
    setOut((o) => ({ ...o, [m.hostId]: { state: "done", result } }));
    return result.ok;
  };
  return { out, busy, sendTo };
}

function HubKeysView({ machines }: { machines: KeyMachine[] }): ReactNode {
  const writes = useWritesEnabled();
  const ack = useAckKeyChange();
  const [ackError, setAckError] = useState<string | null>(null);
  const [sealable, setSealable] = useState<boolean | null>(null);
  useEffect(() => {
    void supportsX25519().then(setSealable, () => setSealable(false));
  }, []);
  // Deep link `&machine=<name>`: that machine is marked in every card and the Keys section is scrolled to the top of its scroller (never the window).
  const focusName = useHashQuery().get("machine");
  const focused = focusName ? machines.find((m) => m.machine === focusName || m.hostId === focusName)?.hostId : undefined;
  const wantsKeys = useHashQuery().get("section") === "keys";
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el || !wantsKeys) return;
    let pane: HTMLElement | null = el.parentElement;
    while (pane && !["auto", "scroll"].includes(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
    if (pane) pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8;
  }, [wantsKeys]);
  const acknowledge = async (m: KeyMachine) => {
    setAckError(null);
    const r = await ack.run({
      machine: m.hostId,
      fingerprint: m.fingerprint ?? "",
    });
    if (!r.ok) setAckError(r.error.message || "Not saved.");
  };
  return (
    <div ref={root} data-testid="pack-keys" className="flex flex-col gap-3 text-sm">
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
      {sealable === false ? <p data-testid="keys-no-x25519">{X25519_MISSING}</p> : null}
      {cardProviders.map((p) => (
        <HubProviderCard key={p.id} provider={p} machines={machines} focused={focused} sealable={sealable === true} />
      ))}
      {!writes ? <p className="text-muted-foreground">Offline: keys can only be sent while the hub is reachable.</p> : null}
    </div>
  );
}

function HubProviderCard({
  provider,
  machines,
  focused,
  sealable,
}: {
  provider: CardProvider;
  machines: KeyMachine[];
  focused: string | undefined;
  sealable: boolean;
}): ReactNode {
  const { slot } = provider;
  const writes = useWritesEnabled();
  const { out, busy, sendTo } = useSealedSend(slot);
  const { uses, set: setUse, error: useError } = useSetKeyUses(provider.id, provider.capabilities);
  // A machine whose key changed is never sealed to until the owner accepts the new key.
  const targets = machines.filter((m) => m.canSetKeys && m.pubkey && !m.keyChanged);
  const [picked, setPicked] = useState<string[]>(() => targets.map((m) => m.hostId));
  const [saved, setSaved] = useState(false);
  const set = machines.some((m) => m.slots.some((s) => s.slot === slot && s.present));
  const state: CardState = busy ? { kind: "checking" } : saved ? { kind: "saved" } : { kind: "idle" };
  // Only the Anthropic key reaches wolves, and only API-key wolves.
  const restarting = slot === "anthropic" ? machines.filter((m) => picked.includes(m.hostId)).flatMap((m) => apiWolves(m).map((w) => ({ w, m }))) : [];
  const midReply = restarting.filter(({ w, m }) => (m.midReply ?? []).includes(w)).map(({ w, m }) => `${w} on ${m.machine}`);
  const cards: CardMachine[] = machines.map((m) => {
    const o = out[m.hostId];
    const text = o?.state === "done" ? outcomeText(o.result, slot) : null;
    const has = m.slots.find((s) => s.slot === slot)?.source === "pack";
    const why = whyNotTarget(m);
    return {
      id: m.hostId,
      name: m.machine,
      checked: picked.includes(m.hostId),
      focused: m.hostId === focused,
      disabledNote: why,
      note: (
        <>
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
          {has ? <Button disabled={busy || !writes} onClick={() => void sendTo(m, "remove", "")}>{`Remove from ${m.machine}`}</Button> : null}
          {has ? <span className="text-muted-foreground">If this machine&apos;s environment sets a key, it falls back to the environment key.</span> : null}
        </>
      ),
    };
  });
  const onSave = async (key: string) => {
    setSaved(false);
    const results = await Promise.all(machines.filter((m) => picked.includes(m.hostId)).map((m) => sendTo(m, "set", key)));
    setSaved(results.length > 0 && results.every(Boolean));
  };
  return (
    <ProviderCard
      provider={provider}
      set={set}
      uses={uses}
      onUse={setUse}
      state={state}
      canSave={writes && sealable && picked.length > 0}
      onSave={(k) => void onSave(k)}
      machines={cards}
      onMachine={(id, on) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))}
      extra={
        <>
          {useError ? (
            <p role="alert" className="text-destructive">
              {oneLine(useError)}
            </p>
          ) : null}
          {slot === "anthropic" ? (
            <p data-testid="keys-restarts" className="text-muted-foreground">
              {restarting.length ? `Saving restarts ${restarting.map(({ w, m }) => `${w} on ${m.machine}`).join(", ")}.` : "Saving restarts no wolves."}
            </p>
          ) : null}
          {midReply.length ? (
            <p data-testid="keys-midreply" className="text-destructive">
              Saving restarts the wolves that use this key. Mid-reply right now: {midReply.join(", ")}. They will be cut off.
            </p>
          ) : null}
          <p className="text-muted-foreground">Sealed in transit: the console and the hub can&apos;t read it on the way.</p>
        </>
      }
    />
  );
}
