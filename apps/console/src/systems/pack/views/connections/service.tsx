"use client";
import { parseGoogleUrl, type Connection, type ServiceBlock, type ToolRule } from "@wolfpack/protocol";
import { useState, type ReactNode } from "react";
import { refusalText } from "../../../../shared/app/refusal";
import { loadOf } from "../../../../shared/query/hooks";
import { QueryView } from "../../../../shared/query/query-view";
import { goTo } from "../../../../shared/shell/route-seam";
import { Button, Chip } from "../../../../shared/ui/page";
import { heldUser, wasHeld, type HelperTrust, type KeyTrust } from "../../connection-trust";
import { useConnection, useConnectionWrites, usePoll, useConnectionsOnline } from "../../hooks";
import { connectionChip, FAILURE_TEXT, isPending } from "../../model/connections";
import { CATALOGUE_FAILED, notSaved, orphaned, READABLE_LABEL, shownAddress, visible } from "../../model/helper";
import { HelperProgress, HelperProtection, More } from "./helper";
import { TrustNotice } from "./key-form";
import { Alert, focusOnShow, HINT, LinkButton, NotProtected, PrivateWarning } from "./parts";
import { useDemo } from "./demo";
import { SettingsActions } from "../settings-actions";
import type { GoogleStep } from "./google";
import { GoogleConnect } from "./google-connect";
import { GoogleDisconnect, GoogleSignOut, GoogleSummary, GoogleTools } from "./google-service";
import { SignIn } from "./sign-in";
import { markWaitingBlocks, Tools } from "./tools";

const MAY_KEEP =
  "The computer may keep the key. If this connection stays listed, open it again for the command that removes it there. Revoking the key at the service is the sure way.";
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
  helper,
  fresh,
  listHref,
  replaceHref,
  moveHref,
  moving = false,
  oldKeyStuck = false,
  embedded = false,
  blocksAdded = [],
}: {
  blocksAdded?: ServiceBlock[] | undefined;
  wolf: string;
  id: string;
  trust: KeyTrust;
  helper: HelperTrust;
  fresh: boolean;
  listHref: string;
  replaceHref: (approve: boolean) => string;
  moveHref?: string | undefined;
  moving?: boolean;
  oldKeyStuck?: boolean;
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
  usePoll(conn !== undefined && (isPending(conn) || listDue || (q.data?.tools.some((t) => t.pending) ?? false)), q.refresh);

  const why = (e: { code?: string; message: string }) => (conn?.runsOn === "helper" && e.code === "conflict" ? notSaved(e.message) : visible(refusalText(e)));

  const save = async (rules: ToolRule[], note?: string) => {
    if (rules.length === 0) return;
    setNotice(null);
    const r = await setRules.run({ id, rules });
    if (!r.ok) return setNotice({ ok: false, text: r.error.code === "conflict" && conn?.runsOn !== "helper" ? STALE : why(r.error) });
    if (conn?.runsOn === "helper")
      return setNotice({ ok: true, text: "Sent. It counts once the helper has taken it; more access also needs confirmation on the computer." });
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
    setNotice({ ok: false, text: `${name} was not disconnected. ${why(r.error)}` });
  };

  const leave = async (name: string) => {
    setNotice(null);
    const r = await signOut.run({ id });
    setLeavingSignIn(false);
    if (r.ok) return;
    setNotice({ ok: false, text: `${name} was not signed out. ${visible(refusalText(r.error))}` });
  };

  const confirmSignIn = () => {
    setNotice(null);
    setChosen(false);
    setFinished(true);
  };

  return (
    <QueryView load={loadOf(q)} loadingText="Loading service…" onRetry={q.refresh}>
      {({ connection: c, tools: listed, capturedAt, omitted }) => {
        const tools = markWaitingBlocks(c, blocksAdded, listed);
        const chip = connectionChip(c);
        const name = visible(c.name);
        const leaving = c.state === "disconnecting";
        const oauth = c.auth === "oauth";
        const google = c.service === "google";
        const held = c.runsOn === "helper";
        const lost = orphaned(c);
        const downgraded = !held && !leaving && wasHeld(demo, wolf, c.id);
        const replaceable = !oauth && !leaving && !lost && !downgraded && (held || (!c.keyPending && c.state !== "waiting"));
        const listFailure = c.keyPending || (c.waiting && c.keyCode) ? undefined : c.catalogueFailed;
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
        const settled = chip.tone === "ok" && !c.failure && !c.signInPending && !c.signIn;
        if ((finished || (fresh && tools.every((t) => t.mode === "off"))) && !chosen && settled && capturedAt !== null)
          return (
            <div role="status" className="flex flex-col items-center gap-3 px-4 py-12 text-center">
              <Chip tone="ok">Connected</Chip>
              <h3 className="text-xl font-semibold [overflow-wrap:anywhere]">{name} is connected</h3>
              {c.readableByWolf ? <p className="text-sm">{READABLE_LABEL}</p> : null}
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
                {replaceable && (c.state === "connected" || held) ? (
                  <LinkButton href={replaceHref(false)}>{c.state === "connected" ? "Replace key" : "Type the key again"}</LinkButton>
                ) : null}
                {moveHref ? <LinkButton href={moveHref}>Move to the locked helper</LinkButton> : null}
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
              <Alert title={`${wolf} will lose access to ${name}.`}>
                {google ? (
                  <GoogleDisconnect signedIn={signedIn} shared={c.googleShared === true} revokeAll={revokeAll} onRevokeAll={setRevokeAll} />
                ) : c.movedFrom ? (
                  <>
                    <p>The move is cancelled, and the old connection stays disconnected. Revoke the old key at the service.</p>
                    {lost ? <p>{MAY_KEEP}</p> : null}
                  </>
                ) : lost ? (
                  <p>{MAY_KEEP}</p>
                ) : held ? (
                  <p>The helper removes the key when it next asks the hub. Revoking the key at the service is the sure way.</p>
                ) : (
                  <p>
                    {oauth
                      ? "The wolf deletes its copy of the sign-in now, or when it returns. Ending the access at the service is the sure way."
                      : "The key file is deleted now, or when the wolf returns. Revoking the key at the service is the sure way."}
                  </p>
                )}
                {!c.movedFrom && c.readableByWolf ? <p>If you moved this here from {wolf}, the old connection does not come back.</p> : null}
                <p>A call that is already running will finish.</p>
                <span className="flex flex-wrap gap-2">
                  <Button danger busy={disconnect.busy} disabled={!writes} onClick={() => void drop(name, c.googleShared === true)}>
                    Confirm: disconnect {name}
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
              <Alert title={`${wolf} will be signed out of ${name}.`}>
                <p>Its tools and rules are removed. Signing in again starts with everything off.</p>
                {google && signedIn ? <GoogleSignOut shared={c.googleShared === true} /> : null}
                <span className="flex flex-wrap gap-2">
                  <Button danger busy={signOut.busy} disabled={!writes} onClick={() => void leave(name)}>
                    Confirm: sign out of {name}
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
              <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{name}</h3>
              <Chip tone={chip.tone}>{chip.text}</Chip>
              {google ? null : (
                <span className={`w-full ${HINT} [overflow-wrap:anywhere]`}>
                  <bdi>{shownAddress(c.url)}</bdi>
                </span>
              )}
            </div>
            {google ? <GoogleSummary url={c.url} /> : null}
            {lastStep ? null : controls}
            {trust.state === "changed" ? <TrustNotice wolf={wolf} trust={trust} signIn={oauth} /> : null}
            {held ? (
              <HelperProgress
                connection={c}
                remove={{ disabled: !writes, busy: disconnect.busy, run: () => void drop(name, false) }}
                wolf={wolf}
                demo={demo}
                user={heldUser(demo, wolf, c.id)}
                oldKeyStuck={oldKeyStuck}
                canType={replaceable}
              />
            ) : null}
            {leaving && !held ? (
              <p role="status" className="text-sm">
                {moving
                  ? `Being moved to the locked helper. It is off now. ${wolf} deletes its key file when it confirms, so ${wolf} must be running for that.`
                  : oauth
                    ? `Off now. ${wolf} deletes its copy of the sign-in when it confirms. Ending the access at the service is the sure way.`
                    : `Off now. The key file is deleted when ${wolf} confirms. Revoking the key at the service is the sure way.`}
              </p>
            ) : null}
            {c.signOutPending && c.state === "off" ? (
              <p role="status" className="text-sm">
                Signed out here. Waiting for {wolf} to delete its copy.
              </p>
            ) : null}
            {leaving && c.failure && !held ? (
              <Alert title={oauth ? `${wolf} could not finish removing the sign-in.` : `${wolf} could not delete its key file.`}>
                <p>{oauth ? "End the access at the service." : "Revoke the key at the service."}</p>
              </Alert>
            ) : null}
            {downgraded ? (
              <Alert title="The hub now says the wolf holds this key">
                <p>
                  This browser remembers that the locked helper held it, so {oauth ? "no sign-in is offered" : `no key is sent to ${wolf}`}. Disconnect this
                  service and add it again.
                </p>
              </Alert>
            ) : null}
            {oauth && !leaving && held ? (
              <Alert title="The hub says the locked helper holds this key">
                <p>So no sign-in is offered. Disconnect this service and add it again.</p>
              </Alert>
            ) : null}
            {oauth && !leaving && !held && !downgraded ? (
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
            {!oauth && !held && !leaving && (c.state === "waiting" || c.keyPending) ? (
              <p role="status" className="text-sm">
                Waiting for {wolf} to check the key… This takes a few seconds while the wolf is online.
              </p>
            ) : null}
            {!oauth && !held && !leaving && c.failure ? (
              c.failure.reason === "private_network" && !downgraded ? (
                <PrivateAsk c={c} href={replaceHref(true)} />
              ) : (
                <Alert title={c.state === "connected" ? "The new key did not work. The old key is still in use." : "The key failed."}>
                  <p>{FAILURE_TEXT[c.failure.reason]}</p>
                  {replaceable ? <LinkButton href={replaceHref(false)}>Enter a key again</LinkButton> : null}
                </Alert>
              )
            ) : null}
            {held ? (
              <HelperProtection connection={c} helper={helper} user={heldUser(demo, wolf, c.id)} />
            ) : (
              <>
                <NotProtected signIn={oauth} keptBy={wolf} />
                <p className={HINT}>
                  Loops can't use services yet. With “Ask first” you OK each call before it is sent; this guides {wolf}, it does not lock it out. A call that is
                  already running finishes when you turn something off.
                </p>
              </>
            )}
            {notice ? (
              <p role={notice.ok ? "status" : "alert"} className={`text-sm [overflow-wrap:anywhere] ${notice.ok ? "" : "text-destructive"}`}>
                {notice.text}
              </p>
            ) : null}
            {held && !lost && !leaving && c.state !== "off" && listFailure ? (
              <p role="status" className="text-sm">
                {CATALOGUE_FAILED[listFailure]}
                {capturedAt === null ? "" : " The list below may be out of date."}
              </p>
            ) : null}
            {!leaving && c.state !== "off" && capturedAt === null && !(held && (listFailure || lost)) ? (
              <p className={HINT}>
                {!held
                  ? `No tool list yet. It appears once ${oauth ? "you have signed in" : `${wolf} has checked the key`}.`
                  : c.state === "connected"
                    ? "No tool list yet. Still empty after a while? Check the key."
                    : "The tool list appears once the key is in use."}
              </p>
            ) : null}
            {held && !leaving && capturedAt === null && c.state === "connected" && !lost && !c.catalogueFailed ? (
              <More title="Limits">
                <p>The helper reads no list over 1 MiB or 1000 tools.</p>
                <p>A wrong key or a bad answer from the service also leaves it empty.</p>
              </More>
            ) : null}
            {leaving || c.state === "off" || capturedAt === null ? null : (
              <>
                {omitted ? (
                  <p role="status" className="text-sm">
                    {omitted} {omitted === 1 ? "tool was" : "tools were"} left out of this list. {wolf} can't use them.
                  </p>
                ) : null}
                {google ? (
                  <GoogleTools url={c.url} tools={tools} disabled={!writes || setRules.busy} save={(r, note) => void save(r, note)} />
                ) : (
                  <Tools
                    service={c.service}
                    tools={tools}
                    held={held}
                    disabled={!writes || setRules.busy || (held && lost)}
                    save={(r, note) => void save(r, note)}
                  />
                )}
              </>
            )}
          </div>
        );
      }}
    </QueryView>
  );
}
