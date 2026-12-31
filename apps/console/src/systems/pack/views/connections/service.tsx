"use client";
import { parseGoogleUrl, type Connection, type ToolRule } from "@wolfpack/protocol";
import { useState, type ReactNode } from "react";
import { refusalText } from "../../../../shared/app/refusal";
import { loadOf } from "../../../../shared/query/hooks";
import { QueryView } from "../../../../shared/query/query-view";
import { goTo } from "../../../../shared/shell/route-seam";
import { Button, Chip } from "../../../../shared/ui/page";
import { useConnection, useConnectionWrites, usePoll, type KeyTrust, useConnectionsOnline } from "../../hooks";
import { connectionChip, FAILURE_TEXT, isPending } from "../../model/connections";
import { TrustNotice } from "./key-form";
import { Alert, focusOnShow, HINT, LinkButton, NotProtected, PrivateWarning } from "./parts";
import { useDemo } from "./demo";
import { SettingsActions } from "../settings-actions";
import type { GoogleStep } from "./google";
import { GoogleConnect } from "./google-connect";
import { GoogleDisconnect, GoogleSignOut, GoogleSummary, GoogleTools } from "./google-service";
import { SignIn } from "./sign-in";
import { Tools } from "./tools";

const STALE = "The tool list changed before this was saved. It was reloaded and nothing was allowed. Check the tools and choose again.";

function PrivateAsk({ c, href }: { c: Connection; href: string }): ReactNode {
  return (
    <PrivateWarning url={c.url}>
      <p>To allow it, enter the key again. We did not keep it.</p>
      <LinkButton href={href} primary>
        Yes, allow it
      </LinkButton>
    </PrivateWarning>
  );
}

export function ServiceScreen({
  wolf,
  id,
  trust,
  fresh,
  listHref,
  replaceHref,
  embedded = false,
}: {
  wolf: string;
  id: string;
  trust: KeyTrust;
  fresh: boolean;
  listHref: string;
  replaceHref: (approve: boolean) => string;
  embedded?: boolean;
}): ReactNode {
  const writes = useConnectionsOnline();
  const demo = useDemo();
  const q = useConnection(wolf, id, demo);
  const { disconnect, setRules, signOut } = useConnectionWrites(wolf, demo);
  const [asking, setAsking] = useState(false);
  const [changingProject, setChangingProject] = useState<GoogleStep | null>(null);
  const [revokeAll, setRevokeAll] = useState(false);
  const [chosen, setChosen] = useState(false);
  const [leavingSignIn, setLeavingSignIn] = useState(false);
  const [finished, setFinished] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const conn = q.data?.connection;
  const listDue = conn?.state === "connected" && q.data?.capturedAt === null;
  usePoll(conn !== undefined && (isPending(conn) || listDue), q.refresh);

  const save = async (rules: ToolRule[], note?: string) => {
    if (rules.length === 0) return;
    setNotice(null);
    const r = await setRules.run({ id, rules });
    if (!r.ok) return setNotice({ ok: false, text: r.error.code === "conflict" ? STALE : refusalText(r.error) });
    const text = rules.every((x) => x.mode === "off")
      ? "Off. A call that is already running will finish."
      : rules.some((x) => x.mode === "ask")
        ? "Saved. Ask first is on."
        : "Allowed.";
    setNotice({ ok: true, text: note ? `${text} ${note}` : text });
  };
  const drop = async (name: string, shared: boolean) => {
    setNotice(null);
    const r = await disconnect.run({ id, revokeAll: shared && revokeAll });
    setAsking(false);
    if (r.ok) return goTo(listHref);
    setNotice({ ok: false, text: `${name} was not disconnected. ${refusalText(r.error)}` });
  };

  const leave = async (name: string) => {
    setNotice(null);
    const r = await signOut.run({ id });
    setLeavingSignIn(false);
    if (r.ok) return;
    setNotice({ ok: false, text: `${name} was not signed out. ${refusalText(r.error)}` });
  };

  const confirmSignIn = () => {
    setNotice(null);
    setChosen(false);
    setFinished(true);
  };

  return (
    <QueryView load={loadOf(q)} loadingText="Loading service…" onRetry={q.refresh}>
      {({ connection: c, tools, capturedAt, omitted }) => {
        const chip = connectionChip(c);
        const leaving = c.state === "disconnecting";
        const oauth = c.auth === "oauth";
        const google = c.service === "google";
        const replaceable = !oauth && !leaving && !c.keyPending && c.state !== "waiting";
        const signedIn = oauth && c.state !== "off" && (c.state === "connected" || capturedAt !== null);
        const choice = google ? parseGoogleUrl(c.url) : undefined;
        if (changingProject && choice) {
          const back = () => setChangingProject(null);
          return (
            <>
              <SettingsActions embedded={embedded}>
                <Button onClick={back}>Cancel</Button>
              </SettingsActions>
              <GoogleConnect wolf={wolf} backHref={listHref} done={back} existing={{ id: c.id, choice, cancel: back, start: changingProject }} />
            </>
          );
        }
        const settled = c.state === "connected" && !c.keyPending && !c.failure && !c.signInPending && !c.signIn;
        if ((finished || (fresh && tools.every((t) => t.mode === "off"))) && !chosen && settled && capturedAt !== null)
          return (
            <div role="status" className="flex flex-col items-center gap-3 px-4 py-12 text-center">
              <Chip tone="ok">Connected</Chip>
              <h3 className="text-xl font-semibold [overflow-wrap:anywhere]">{c.name} is connected</h3>
              {google ? (
                <GoogleSummary url={c.url} />
              ) : (
                <p className={HINT}>
                  {tools.every((t) => t.mode === "off") ? "Everything is off." : "Your earlier choices were kept."} Choose what {wolf} may do.
                </p>
              )}
              <Button onClick={() => setChosen(true)}>
                {google ? "See" : "Choose"} what {wolf} may do
              </Button>
            </div>
          );
        const lastStep = fresh && google && !leaving && c.state !== "connected";
        const controls = (
          <>
            {!leaving && !asking && !leavingSignIn ? (
              <div className="flex flex-wrap items-center gap-2">
                {replaceable && c.state === "connected" ? <LinkButton href={replaceHref(false)}>Replace key</LinkButton> : null}
                {signedIn ? (
                  <Button disabled={!writes} onClick={() => setLeavingSignIn(true)}>
                    Sign out
                  </Button>
                ) : null}
                <Button danger disabled={!writes} onClick={() => setAsking(true)}>
                  Disconnect
                </Button>
              </div>
            ) : null}
            {asking ? (
              <Alert title={`${wolf} will lose access to ${c.name}.`}>
                {google ? (
                  <GoogleDisconnect signedIn={signedIn} shared={c.googleShared === true} revokeAll={revokeAll} onRevokeAll={setRevokeAll} />
                ) : (
                  <p>
                    {oauth
                      ? "The wolf deletes its copy of the sign-in now, or when it returns. Ending the access at the service is the sure way."
                      : "The key file is deleted now, or when the wolf returns. Revoking the key at the service is the sure way."}
                  </p>
                )}
                <p>A call that is already running will finish.</p>
                <span className="flex flex-wrap gap-2">
                  <Button danger busy={disconnect.busy} disabled={!writes} onClick={() => void drop(c.name, c.googleShared === true)}>
                    Confirm: disconnect {c.name}
                  </Button>
                  <Button
                    onClick={() => {
                      setAsking(false);
                      setRevokeAll(false);
                    }}
                  >
                    Cancel
                  </Button>
                </span>
              </Alert>
            ) : null}
            {leavingSignIn ? (
              <Alert title={`${wolf} will be signed out of ${c.name}.`}>
                <p>Its tools and rules are removed. Signing in again starts with everything off.</p>
                {google && signedIn ? <GoogleSignOut shared={c.googleShared === true} /> : null}
                <span className="flex flex-wrap gap-2">
                  <Button danger busy={signOut.busy} disabled={!writes} onClick={() => void leave(c.name)}>
                    Confirm: sign out of {c.name}
                  </Button>
                  <Button onClick={() => setLeavingSignIn(false)}>Cancel</Button>
                </span>
              </Alert>
            ) : null}
          </>
        );
        return (
          <div className="flex flex-col gap-4">
            {lastStep ? (
              <div className="flex flex-col items-start gap-2">
                <SettingsActions embedded={embedded}>
                  <LinkButton href={listHref}>Cancel</LinkButton>
                </SettingsActions>
                <p className={HINT}>Step 4 of 4</p>
                <h3 ref={focusOnShow} tabIndex={-1} className="text-base font-semibold">
                  Sign in
                </h3>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{c.name}</h3>
              <Chip tone={chip.tone}>{chip.text}</Chip>
              {google ? null : (
                <span className={`w-full ${HINT} [overflow-wrap:anywhere]`}>
                  <bdi>{c.url}</bdi>
                </span>
              )}
            </div>
            {google ? <GoogleSummary url={c.url} /> : null}
            {lastStep ? null : controls}
            {trust.state === "changed" ? <TrustNotice wolf={wolf} trust={trust} signIn={oauth} /> : null}
            {leaving ? (
              <p role="status" className="text-sm">
                {oauth
                  ? `Off now. ${wolf} deletes its copy of the sign-in when it confirms. Ending the access at the service is the sure way.`
                  : `Off now. The key file is deleted when ${wolf} confirms. Revoking the key at the service is the sure way.`}
              </p>
            ) : null}
            {c.signOutPending && c.state === "off" ? (
              <p role="status" className="text-sm">
                Signed out here. Waiting for {wolf} to delete its copy.
              </p>
            ) : null}
            {leaving && c.failure ? (
              <Alert title={oauth ? `${wolf} could not finish removing the sign-in.` : `${wolf} could not delete its key file.`}>
                <p>{oauth ? "End the access at the service." : "Revoke the key at the service."}</p>
              </Alert>
            ) : null}
            {oauth && !leaving ? (
              <SignIn
                wolf={wolf}
                connection={c}
                trust={trust}
                onFinished={confirmSignIn}
                onDifferentProject={() => setChangingProject("project")}
                onEnterClient={() => setChangingProject("client")}
              />
            ) : null}
            {lastStep ? controls : null}
            {!oauth && !leaving && (c.state === "waiting" || c.keyPending) ? (
              <p role="status" className="text-sm">
                Waiting for {wolf} to check the key… This takes a few seconds while the wolf is online.
              </p>
            ) : null}
            {!oauth && !leaving && c.failure ? (
              c.failure.reason === "private_network" ? (
                <PrivateAsk c={c} href={replaceHref(true)} />
              ) : (
                <Alert title={c.state === "connected" ? "The new key did not work. The old key is still in use." : "The key failed."}>
                  <p>{FAILURE_TEXT[c.failure.reason]}</p>
                  {replaceable ? <LinkButton href={replaceHref(false)}>Enter a key again</LinkButton> : null}
                </Alert>
              )
            ) : null}
            <NotProtected signIn={oauth} />
            <p className={HINT}>
              Loops can't use services yet. With “Ask first” you OK each call before it is sent; without protected mode this guides {wolf}, it does not lock it
              out. A call that is already running finishes when you turn something off.
            </p>
            {notice ? (
              <p role={notice.ok ? "status" : "alert"} className={`text-sm [overflow-wrap:anywhere] ${notice.ok ? "" : "text-destructive"}`}>
                {notice.text}
              </p>
            ) : null}
            {leaving || c.state === "off" ? null : capturedAt === null ? (
              <p className={HINT}>No tool list yet. It appears once {oauth ? "you have signed in" : `${wolf} has checked the key`}.</p>
            ) : (
              <>
                {omitted ? (
                  <p role="status" className="text-sm">
                    {omitted} {omitted === 1 ? "tool was" : "tools were"} left out of this list. {wolf} can't use them.
                  </p>
                ) : null}
                {google ? (
                  <GoogleTools url={c.url} tools={tools} disabled={!writes || setRules.busy} save={(r, note) => void save(r, note)} />
                ) : (
                  <Tools service={c.service} tools={tools} disabled={!writes || setRules.busy} save={(r, note) => void save(r, note)} />
                )}
              </>
            )}
          </div>
        );
      }}
    </QueryView>
  );
}
