"use client";
import { ServiceUrlSchema, type Connection, type ListConnectionsResponse } from "@wolfpack/protocol";
import { ChevronRight, Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { useWritesEnabled } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { loadOf } from "../../../../shared/query/hooks";
import { QueryView } from "../../../../shared/query/query-view";
import { goTo, useHashPath, useHashQuery } from "../../../../shared/shell/route-seam";
import { Chip } from "../../../../shared/ui/page";
import { SettingsGroup } from "../../../../shared/ui/settings-rows";
import { useHelperTrust, useKeyTrust, wasHeld } from "../../connection-trust";
import { useConnections, useConnectionWrites, usePoll } from "../../hooks";
import { connectionChip, connectionsHref, demoScenario, isPending, POSTHOG_URL } from "../../model/connections";
import { SettingsActions } from "../settings-actions";
import { movable, orphaned, ownSetupWaits, READABLE_LABEL, visible } from "../../model/helper";
import { useDemo } from "./demo";
import { GoogleConnect } from "./google-connect";
import type { GoogleStep } from "./google";
import { HelperList, HelperNews } from "./helper";
import { KeyForm, TrustNotice, type KeyTarget } from "./key-form";
import { HINT, INPUT, LinkButton, PRIMARY } from "./parts";
import { ServiceScreen } from "./service";

const TILE = "flex items-center gap-3 rounded-2xl border border-border bg-card p-4 text-left text-sm hover:bg-accent";
const ICON = "grid size-8 shrink-0 place-items-center rounded-lg bg-accent font-semibold";
const SUBTITLES: Record<Connection["service"], string> = { posthog: "Product numbers", google: "Gmail and Calendar", other: "Other service" };

const underWay = (c: Connection) => c.state !== "disconnecting" && !orphaned(c);
const movingAway = (rows: Connection[], id: string) => rows.some((x) => x.movedFrom === id && underWay(x));
const keptText = (wolf: string, c: Connection, rows: Connection[]) => {
  if (movingAway(rows, c.id)) return "Being moved to the locked helper";
  if (c.movedFrom) return underWay(c) ? "Being moved to the locked helper" : c.state === "disconnecting" ? "Move cancelled" : "Move not finished";
  if (c.runsOn !== "helper") return `${c.auth === "oauth" ? "Sign-in" : "Key"} with ${wolf}`;
  return c.state === "connected" && !orphaned(c) ? "Key in the locked helper" : "For the locked helper";
};

function List({ wolf, rows, href }: { wolf: string; rows: Connection[]; href: (id: string) => string }): ReactNode {
  if (rows.length === 0)
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
        <h3 className="text-xl font-semibold">No services yet</h3>
        <p className={HINT}>Connect tools so {wolf} can use them.</p>
      </div>
    );
  return (
    <>
      <p className={HINT}>Outside services {wolf} can use.</p>
      <SettingsGroup>
        {rows.map((c) => (
          <a
            key={c.id}
            href={href(c.id)}
            className="flex min-h-[52px] items-center gap-3 border-t border-border px-3.5 py-2 text-sm first:border-t-0 hover:bg-accent"
          >
            <span aria-hidden="true" className={ICON}>
              {visible(c.name).slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {visible(c.name)}
              <span className={`block ${HINT}`}>{SUBTITLES[c.service]}</span>
              <span className={`block ${HINT}`}>
                {keptText(wolf, c, rows)} · {c.readableByWolf ? READABLE_LABEL : "Not protected"}
              </span>
            </span>
            <Chip tone={connectionChip(c).tone}>{connectionChip(c).text}</Chip>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </a>
        ))}
      </SettingsGroup>
      <p className={HINT}>Loops can't use services yet.</p>
    </>
  );
}

const CHOICE = "flex flex-col items-start gap-2 rounded-2xl border border-border bg-card p-4";
const hostName = (url: string) => new URL(url).host.slice(0, 64);

function OtherAddress({ wolf, back, withKey, done }: { wolf: string; back: string; withKey: (url: string) => void; done: (id: string) => string }): ReactNode {
  const writes = useWritesEnabled();
  const { create } = useConnectionWrites(wolf, useDemo());
  const [url, setUrl] = useState("");
  const [bad, setBad] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checked = () => {
    const parsed = ServiceUrlSchema.safeParse(url.trim());
    setBad(!parsed.success);
    return parsed.success ? parsed.data : null;
  };
  const withSignIn = async () => {
    const address = checked();
    if (address === null || create.busy) return;
    setError(null);
    const id = `cn-${globalThis.crypto.randomUUID()}`;
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const r = await create.run({ id, changeId, auth: "oauth", service: "other", name: hostName(address), url: address });
    if (r.ok) return goTo(done(id));
    setError(visible(refusalText(r.error)));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    checked();
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
      <label htmlFor="service-address" className="text-sm font-medium">
        Web address
      </label>
      <input
        id="service-address"
        type="url"
        autoComplete="off"
        placeholder="https://tools.example.com/mcp"
        value={url}
        onInput={(e) => setUrl(e.currentTarget.value)}
        className={`${INPUT} flex-none`}
      />
      {bad ? (
        <p role="alert" className="text-sm text-destructive">
          Enter an http or https address, without a user name, password or # part.
        </p>
      ) : null}
      <p className="text-sm">How does it let {wolf} in? The service's help pages say which.</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
        <div className={CHOICE}>
          <button
            type="button"
            onClick={() => {
              const address = checked();
              if (address !== null) withKey(address);
            }}
            disabled={!url.trim()}
            className={PRIMARY}
          >
            With a key
          </button>
          <p className={HINT}>You copy a key from the service.</p>
        </div>
        <div className={CHOICE}>
          <button type="button" onClick={() => void withSignIn()} disabled={!url.trim() || !writes || create.busy} className={PRIMARY}>
            {create.busy ? "Connecting…" : "With a sign-in"}
          </button>
          <p className={HINT}>You sign in on the service's own page.</p>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div>
        <LinkButton href={back}>Back</LinkButton>
      </div>
    </form>
  );
}

const SERVICE_NAME = "Gmail and Google Calendar";

function GoogleTile({ existing, href }: { existing: Connection | undefined; href: string }): ReactNode {
  return (
    <a className={TILE} href={href}>
      <span aria-hidden="true" className={ICON}>
        G
      </span>
      <span>
        {SERVICE_NAME}
        <span className={`block ${HINT}`}>
          {!existing
            ? "Mail and events"
            : existing.state === "disconnecting"
              ? "Disconnecting. You can add it again when that is done."
              : "Already added. Open it."}
        </span>
      </span>
    </a>
  );
}

function GoogleAdd({ wolf, existing, href }: { wolf: string; existing: Connection | undefined; href: (to: Record<string, string>) => string }): ReactNode {
  const query = useHashQuery();
  const [foundOnArrival] = useState(existing !== undefined);
  const [chosenHere, setChosenHere] = useState(false);
  if (foundOnArrival && existing)
    return (
      <>
        <p className="text-sm">
          {existing.state === "disconnecting"
            ? `Google is still disconnecting from ${wolf}. You can add it again when that is done.`
            : `${wolf} already has a Google connection.`}
        </p>
        <div>
          <LinkButton href={href({ connections: existing.id })}>Open Google</LinkButton>
        </div>
      </>
    );
  const asked = query.get("step");
  const step: GoogleStep = chosenHere && (asked === "project" || asked === "client") ? asked : "choose";
  const go = (to: GoogleStep) => {
    setChosenHere(true);
    goTo(href({ connections: "google", ...(to === "choose" ? {} : { step: to }) }));
  };
  return <GoogleConnect wolf={wolf} backHref={href({ connections: "add" })} done={(id) => goTo(href({ connections: id, new: "1" }))} at={{ step, go }} />;
}

function Screens({ wolf, data, embedded }: { wolf: string; data: ListConnectionsResponse; embedded: boolean }): ReactNode {
  const path = useHashPath();
  const query = useHashQuery();
  const [address, setAddress] = useState<string | null>(null);
  const demo = useDemo();
  const trust = useKeyTrust(wolf, data.wolfKey, demo);
  const helper = useHelperTrust(wolf, data.helper, demo);
  const href = (to: Record<string, string>) => connectionsHref(path, query, to);
  const screen = query.get("connections") ?? "list";
  const list = href({ connections: "list" });
  const add = href({ connections: "add" });
  const cancel = (
    <SettingsActions embedded={embedded}>
      <LinkButton href={list}>Cancel</LinkButton>
    </SettingsActions>
  );
  const keyScreen = (title: string, target: KeyTarget, back: string) => (
    <>
      <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{title}</h3>
      {data.helper ? <HelperNews enrolled={data.helper} matched={helper.state === "ok"} /> : null}
      {target.id && target.readableByWolf ? <p className="text-sm">Type a newly made key: {wolf} could read the old one.</p> : null}
      {target.movedFrom ? (
        <p className="text-sm">
          Make a new key at the service and paste that one here. {wolf} could read the old one. The service stops working until you confirm the change on the
          computer. All tools start Off. Afterwards, revoke the old key at the service.
        </p>
      ) : null}
      <KeyForm
        key={target.movedFrom ?? target.id ?? target.url}
        wolf={wolf}
        trust={trust}
        helper={helper}
        target={target}
        back={back}
        done={(id) => href({ connections: id, new: "1" })}
      />
    </>
  );
  const otherScreen = (
    <>
      {cancel}
      <h3 className="text-base font-semibold">Other service</h3>
      <OtherAddress
        wolf={wolf}
        back={add}
        done={(id) => href({ connections: id, new: "1" })}
        withKey={(url) => {
          setAddress(url);
          goTo(href({ connections: "key", service: "other" }));
        }}
      />
    </>
  );

  const google = data.connections.find((c) => c.service === "google");

  if (screen === "add")
    return (
      <>
        {cancel}
        <h3 className="text-base font-semibold">Add service</h3>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
          <a className={TILE} href={href({ connections: "key", service: "posthog" })}>
            <span aria-hidden="true" className={ICON}>
              P
            </span>
            <span>
              PostHog<span className={`block ${HINT}`}>Product numbers</span>
            </span>
          </a>
          <GoogleTile existing={google} href={href(google ? { connections: google.id } : { connections: "google" })} />
          <a className={TILE} href={href({ connections: "other" })}>
            <span aria-hidden="true" className={ICON}>
              <Plus className="size-4" />
            </span>
            <span>
              Other service<span className={`block ${HINT}`}>Use its web address</span>
            </span>
          </a>
        </div>
      </>
    );
  if (screen === "other") return otherScreen;
  if (screen === "google")
    return (
      <>
        {cancel}
        <h3 className="text-base font-semibold">{SERVICE_NAME}</h3>
        <GoogleAdd wolf={wolf} existing={google} href={href} />
      </>
    );
  if (screen === "key") {
    if (query.get("service") === "posthog")
      return (
        <>
          {cancel}
          {keyScreen("Connect PostHog", { service: "posthog", name: "PostHog", url: POSTHOG_URL, keyHeader: "Authorization" }, add)}
        </>
      );
    const url = address ?? (demoScenario(query) ? "https://tools.example.com/mcp" : null);
    if (url === null) return otherScreen;
    const host = hostName(url);
    return (
      <>
        {cancel}
        {keyScreen(`Connect ${host}`, { service: "other", name: host, url, keyHeader: "Authorization" }, href({ connections: "other" }))}
      </>
    );
  }
  if (screen !== "list") {
    const c = data.connections.find((x) => x.id === screen);
    if (!c)
      return (
        <>
          <p className="text-sm">This service is no longer connected.</p>
          <div>
            <LinkButton href={list}>Back to Connections</LinkButton>
          </div>
        </>
      );
    const replace = query.get("replace");
    const canMove = movable(c) && !wasHeld(demo, wolf, c.id);
    const inForce = data.helper !== undefined && !ownSetupWaits(data.helper);
    if (query.get("move") && canMove) {
      const back = href({ connections: c.id });
      return (
        <>
          <SettingsActions embedded={embedded}>
            <LinkButton href={back}>Cancel</LinkButton>
          </SettingsActions>
          {keyScreen(
            `Move ${visible(c.name)} to the locked helper`,
            {
              service: c.service,
              name: c.name,
              url: c.url,
              keyHeader: c.keyHeader ?? "Authorization",
              ...(c.privateOrigin ? { privateOrigin: c.privateOrigin } : {}),
              runsOn: "helper",
              movedFrom: c.id,
            },
            back,
          )}
        </>
      );
    }
    if (replace && c.auth === "key") {
      const origin = new URL(c.url).origin;
      const allowed = c.privateOrigin === origin || (replace === "private" && c.failure?.reason === "private_network");
      const privateOrigin = allowed ? origin : undefined;
      const back = href({ connections: c.id });
      return (
        <>
          <SettingsActions embedded={embedded}>
            <LinkButton href={back}>Cancel</LinkButton>
          </SettingsActions>
          {keyScreen(
            `New key for ${visible(c.name)}`,
            {
              id: c.id,
              service: c.service,
              name: c.name,
              url: c.url,
              keyHeader: c.keyHeader ?? "Authorization",
              runsOn: c.runsOn ?? "wolfd",
              ...(c.readableByWolf ? { readableByWolf: true } : {}),
              ...(c.runsOn === "helper" ? (c.privateOrigin ? { privateOrigin: c.privateOrigin } : {}) : privateOrigin ? { privateOrigin } : {}),
            },
            back,
          )}
        </>
      );
    }
    return (
      <ServiceScreen
        key={c.id}
        wolf={wolf}
        id={c.id}
        trust={trust}
        helper={helper}
        blocksAdded={data.pendingBlocks?.added}
        moving={movingAway(data.connections, c.id)}
        oldKeyStuck={data.connections.some((x) => x.id === c.movedFrom && x.state === "disconnecting" && x.failure !== undefined)}
        fresh={query.get("new") === "1"}
        listHref={list}
        embedded={embedded}
        replaceHref={(approve) => href({ connections: c.id, replace: approve ? "private" : "1" })}
        moveHref={canMove && inForce && (helper.state === "ok" || helper.state === "new") ? href({ connections: c.id, move: "1" }) : undefined}
      />
    );
  }
  return (
    <>
      {data.wolfKey || data.helper ? (
        <SettingsActions embedded={embedded}>
          <LinkButton href={add} primary>
            Add service
          </LinkButton>
        </SettingsActions>
      ) : null}
      {data.helper && trust.state === "none" ? null : <TrustNotice wolf={wolf} trust={trust} />}
      <HelperList helper={helper} enrolled={data.helper} connections={data.connections} pendingBlocks={data.pendingBlocks} />
      <List wolf={wolf} rows={data.connections} href={(id) => href({ connections: id })} />
    </>
  );
}
export function Connections({ wolf, embedded }: { wolf: string; embedded: boolean }): ReactNode {
  const q = useConnections(wolf, useDemo());
  const blocksDue = q.data?.pendingBlocks !== undefined && !q.data.pendingBlocks.failed;
  usePoll((q.data?.connections.some(isPending) ?? false) || blocksDue, q.refresh);
  return (
    <div className={`flex min-w-0 flex-col gap-4 ${embedded ? "py-1" : "px-4 py-3"}`}>
      <QueryView load={loadOf(q)} loadingText="Loading services…" onRetry={q.refresh}>
        {(data) => <Screens wolf={wolf} data={data} embedded={embedded} />}
      </QueryView>
    </div>
  );
}
