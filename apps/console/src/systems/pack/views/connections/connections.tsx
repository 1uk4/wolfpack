"use client";
import { ServiceUrlSchema, type Connection, type ListConnectionsResponse } from "@wolfpack/protocol";
import { ChevronRight, Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { loadOf } from "../../../../shared/query/hooks";
import { QueryView } from "../../../../shared/query/query-view";
import { goTo, useHashPath, useHashQuery } from "../../../../shared/shell/route-seam";
import { Chip } from "../../../../shared/ui/page";
import { SettingsGroup } from "../../../../shared/ui/settings-rows";
import { useConnections, useKeyTrust, usePoll } from "../../hooks";
import { connectionChip, connectionsHref, isPending, POSTHOG_URL } from "../../model/connections";
import { SettingsActions } from "../settings-actions";
import { KeyForm, TrustNotice, type KeyTarget } from "./key-form";
import { HINT, INPUT, LinkButton, PRIMARY } from "./parts";
import { ServiceScreen } from "./service";

const TILE = "flex items-center gap-3 rounded-2xl border border-border bg-card p-4 text-left text-sm hover:bg-accent";
const ICON = "grid size-8 shrink-0 place-items-center rounded-lg bg-accent font-semibold";
const subtitle = (c: Connection) => (c.service === "posthog" ? "Product numbers" : "Other service");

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
              {c.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {c.name}
              <span className={`block ${HINT}`}>{subtitle(c)}</span>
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

function OtherAddress({ back, next }: { back: string; next: (url: string) => void }): ReactNode {
  const [url, setUrl] = useState("");
  const [bad, setBad] = useState(false);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const parsed = ServiceUrlSchema.safeParse(url.trim());
    setBad(!parsed.success);
    if (parsed.success) next(parsed.data);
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
      <p className={HINT}>You copy a key from the service. Its help pages say where to find it.</p>
      <div className="flex flex-wrap justify-between gap-2">
        <LinkButton href={back}>Back</LinkButton>
        <button type="button" onClick={() => submit()} disabled={!url.trim()} className={PRIMARY}>
          With a key
        </button>
      </div>
    </form>
  );
}

function Screens({ wolf, data, embedded }: { wolf: string; data: ListConnectionsResponse; embedded: boolean }): ReactNode {
  const path = useHashPath();
  const query = useHashQuery();
  const [address, setAddress] = useState<string | null>(null);
  const trust = useKeyTrust(wolf, data.wolfKey, query.get("demo"));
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
      <KeyForm key={target.id ?? target.url} wolf={wolf} trust={trust} target={target} back={back} done={(id) => href({ connections: id, new: "1" })} />
    </>
  );
  const otherScreen = (
    <>
      {cancel}
      <h3 className="text-base font-semibold">Other service</h3>
      <OtherAddress
        back={add}
        next={(url) => {
          setAddress(url);
          goTo(href({ connections: "key", service: "other" }));
        }}
      />
    </>
  );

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
  if (screen === "key") {
    if (query.get("service") === "posthog")
      return (
        <>
          {cancel}
          {keyScreen("Connect PostHog", { service: "posthog", name: "PostHog", url: POSTHOG_URL, keyHeader: "Authorization" }, add)}
        </>
      );
    const url = address ?? (query.get("demo") ? "https://tools.example.com/mcp" : null);
    if (url === null) return otherScreen;
    const host = new URL(url).host.slice(0, 64);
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
    if (replace) {
      const privateOrigin = replace === "private" ? new URL(c.url).origin : c.privateOrigin;
      const back = href({ connections: c.id });
      return (
        <>
          <SettingsActions embedded={embedded}>
            <LinkButton href={back}>Cancel</LinkButton>
          </SettingsActions>
          {privateOrigin && new URL(c.url).protocol === "http:" ? (
            <p className="text-sm">This address uses plain http, so the key travels unencrypted.</p>
          ) : null}
          {keyScreen(
            `New key for ${c.name}`,
            { id: c.id, service: c.service, name: c.name, url: c.url, keyHeader: c.keyHeader ?? "Authorization", ...(privateOrigin ? { privateOrigin } : {}) },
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
        fresh={query.get("new") === "1"}
        listHref={list}
        replaceHref={(approve) => href({ connections: c.id, replace: approve ? "private" : "1" })}
      />
    );
  }
  return (
    <>
      {data.wolfKey ? (
        <SettingsActions embedded={embedded}>
          <LinkButton href={add} primary>
            Add service
          </LinkButton>
        </SettingsActions>
      ) : null}
      <TrustNotice wolf={wolf} trust={trust} />
      <List wolf={wolf} rows={data.connections} href={(id) => href({ connections: id })} />
    </>
  );
}
export function Connections({ wolf, embedded }: { wolf: string; embedded: boolean }): ReactNode {
  const q = useConnections(wolf, useHashQuery().get("demo"));
  usePoll(q.data?.connections.some(isPending) ?? false, q.refresh);
  return (
    <div className={`flex min-w-0 flex-col gap-4 ${embedded ? "py-1" : "px-4 py-3"}`}>
      <QueryView load={loadOf(q)} loadingText="Loading services…" onRetry={q.refresh}>
        {(data) => <Screens wolf={wolf} data={data} embedded={embedded} />}
      </QueryView>
    </div>
  );
}
