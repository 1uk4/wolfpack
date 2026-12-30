"use client";
import type { Connection, ToolRule } from "@wolfpack/protocol";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { loadOf } from "../../../../shared/query/hooks";
import { QueryView } from "../../../../shared/query/query-view";
import { goTo } from "../../../../shared/shell/route-seam";
import { Button, Chip } from "../../../../shared/ui/page";
import { useConnection, useConnectionWrites, usePoll, type KeyTrust } from "../../hooks";
import { connectionChip, FAILURE_TEXT, isPending } from "../../model/connections";
import { TrustNotice } from "./key-form";
import { Alert, HINT, LinkButton, NotProtected } from "./parts";
import { Tools } from "./tools";

const STALE = "The tool list changed before this was saved. It was reloaded and nothing was allowed. Check the tools and choose again.";

function PrivateAsk({ c, href }: { c: Connection; href: string }): ReactNode {
  return (
    <Alert title="This service is on your own network. This wolf will be able to send requests to it.">
      <p className="[overflow-wrap:anywhere]">
        <bdi>{new URL(c.url).origin}</bdi>
      </p>
      {new URL(c.url).protocol === "http:" ? <p>This address uses plain http, so the key travels unencrypted.</p> : null}
      <p>To allow it, enter the key again. We did not keep it.</p>
      <LinkButton href={href} primary>
        Yes, allow it
      </LinkButton>
    </Alert>
  );
}

export function ServiceScreen({
  wolf,
  id,
  trust,
  fresh,
  listHref,
  replaceHref,
}: {
  wolf: string;
  id: string;
  trust: KeyTrust;
  fresh: boolean;
  listHref: string;
  replaceHref: (approve: boolean) => string;
}): ReactNode {
  const writes = useWritesEnabled();
  const q = useConnection(wolf, id);
  const { disconnect, setRules } = useConnectionWrites(wolf);
  const [asking, setAsking] = useState(false);
  const [chosen, setChosen] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const listDue = q.data?.connection.state === "connected" && q.data.capturedAt === null;
  usePoll(q.data !== undefined && (isPending(q.data.connection) || listDue), q.refresh);

  const save = async (rules: ToolRule[]) => {
    if (rules.length === 0) return;
    setNotice(null);
    const r = await setRules.run({ id, rules });
    if (!r.ok) return setNotice({ ok: false, text: r.error.code === "conflict" ? STALE : refusalText(r.error) });
    setNotice({ ok: true, text: rules.every((x) => x.mode === "off") ? "Off. A call that is already running will finish." : "Allowed." });
  };
  const drop = async (name: string) => {
    setNotice(null);
    const r = await disconnect.run({ id });
    setAsking(false);
    if (r.ok) return goTo(listHref);
    setNotice({ ok: false, text: `${name} was not disconnected. ${refusalText(r.error)}` });
  };

  return (
    <QueryView load={loadOf(q)} loadingText="Loading service…" onRetry={q.refresh}>
      {({ connection: c, tools, capturedAt, omitted }) => {
        const chip = connectionChip(c);
        const leaving = c.state === "disconnecting";
        const replaceable = !leaving && !c.keyPending && c.state !== "waiting";
        if (fresh && !chosen && c.state === "connected" && !c.keyPending && !c.failure && capturedAt !== null && tools.every((t) => t.mode === "off"))
          return (
            <div role="status" className="flex flex-col items-center gap-3 px-4 py-12 text-center">
              <Chip tone="ok">Connected</Chip>
              <h3 className="text-xl font-semibold [overflow-wrap:anywhere]">{c.name} is connected</h3>
              <p className={HINT}>Everything is off. Choose what {wolf} may do.</p>
              <Button onClick={() => setChosen(true)}>Choose what {wolf} may do</Button>
            </div>
          );
        return (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{c.name}</h3>
              <Chip tone={chip.tone}>{chip.text}</Chip>
              <span className={`w-full ${HINT} [overflow-wrap:anywhere]`}>
                <bdi>{c.url}</bdi>
              </span>
            </div>
            {!leaving && !asking ? (
              <div className="flex flex-wrap items-center gap-2">
                {replaceable && c.state === "connected" ? <LinkButton href={replaceHref(false)}>Replace key</LinkButton> : null}
                <Button danger disabled={!writes} onClick={() => setAsking(true)}>
                  Disconnect
                </Button>
              </div>
            ) : null}
            {asking ? (
              <Alert title={`${wolf} will lose access to ${c.name}.`}>
                <p>The key file is deleted now, or when the wolf returns. Revoking the key at the service is the sure way.</p>
                <p>A call that is already running will finish.</p>
                <span className="flex flex-wrap gap-2">
                  <Button danger busy={disconnect.busy} disabled={!writes} onClick={() => void drop(c.name)}>
                    Confirm: disconnect {c.name}
                  </Button>
                  <Button onClick={() => setAsking(false)}>Cancel</Button>
                </span>
              </Alert>
            ) : null}
            {trust.state === "changed" ? <TrustNotice wolf={wolf} trust={trust} /> : null}
            {leaving ? (
              <p role="status" className="text-sm">
                Off now. The key file is deleted when {wolf} confirms. Revoking the key at the service is the sure way.
              </p>
            ) : null}
            {leaving && c.failure ? (
              <Alert title={`${wolf} could not delete its key file.`}>
                <p>Revoke the key at the service.</p>
              </Alert>
            ) : null}
            {!leaving && (c.state === "waiting" || c.keyPending) ? (
              <p role="status" className="text-sm">
                Waiting for {wolf} to check the key… This takes a few seconds while the wolf is online.
              </p>
            ) : null}
            {!leaving && c.failure ? (
              c.failure.reason === "private_network" ? (
                <PrivateAsk c={c} href={replaceHref(true)} />
              ) : (
                <Alert title={c.state === "connected" ? "The new key did not work. The old key is still in use." : "The key failed."}>
                  <p>{FAILURE_TEXT[c.failure.reason]}</p>
                  {replaceable ? <LinkButton href={replaceHref(false)}>Enter a key again</LinkButton> : null}
                </Alert>
              )
            ) : null}
            <NotProtected />
            <p className={HINT}>
              Loops can't use services yet. “Ask first” is not built yet. A call that is already running finishes when you turn something off.
            </p>
            {notice ? (
              <p role={notice.ok ? "status" : "alert"} className={`text-sm ${notice.ok ? "" : "text-destructive"}`}>
                {notice.text}
              </p>
            ) : null}
            {leaving ? null : capturedAt === null ? (
              <p className={HINT}>No tool list yet. It appears once {wolf} has checked the key.</p>
            ) : (
              <>
                {omitted ? (
                  <p role="status" className="text-sm">
                    {omitted} {omitted === 1 ? "tool was" : "tools were"} left out of this list. {wolf} can't use them.
                  </p>
                ) : null}
                <Tools service={c.service} tools={tools} disabled={!writes || setRules.busy} save={(r) => void save(r)} />
              </>
            )}
          </div>
        );
      }}
    </QueryView>
  );
}
