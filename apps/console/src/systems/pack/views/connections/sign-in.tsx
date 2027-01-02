"use client";
import { seal, signInSealContext } from "@wolfpack/client/browser";
import { GOOGLE_NO_PROJECT, signInFailureCause, type Connection, type ConnectionSignIn } from "@wolfpack/protocol";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { refusalText } from "../../../../shared/app/refusal";
import { useHashQuery } from "../../../../shared/shell/route-seam";
import { Button } from "../../../../shared/ui/page";
import type { KeyTrust } from "../../connection-trust";
import { useConnectionWrites, useConnectionsOnline } from "../../hooks";
import { SIGN_IN_FAILURE_TEXT, signInFailureText, staleSignIn } from "../../model/connections";
import { visible } from "../../model/helper";
import { PermissionsDiff } from "./google-permissions";
import { TrustNotice } from "./key-form";
import { useDemo } from "./demo";
import { Alert, focusOnShow, HINT, INPUT, PRIMARY, PrimaryButton, PrivateWarning } from "./parts";

const RETURN_HOST = "127.0.0.1:47814";
const REFUSED = "Nothing was sent to the wolf. The wolf's key changed, or the service is being disconnected. Check the page, then paste the address again.";
const STILL_IN_USE = "The old sign-in is still in use.";
const EARLIER_STILL_WORKS = "Your earlier sign-in still works and nothing changed. Removing the access at Google also ends it.";

const approvals = new Map<string, string>();

function parsed(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}
const isReturnAddress = (address: string) => {
  const u = parsed(address);
  return u?.protocol === "http:" && u.host === RETURN_HOST;
};
const mayOpen = (address: string, privateOrigin: string | undefined) => {
  const u = parsed(address);
  return u?.protocol === "https:" || (u?.protocol === "http:" && u.origin === privateOrigin);
};

const isGooglePage = (address: string) => {
  const u = parsed(address);
  return u?.origin === "https://accounts.google.com" && !u.username && !u.password;
};

function Site({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <p className="[overflow-wrap:anywhere]">
      {label}: <bdi>{value}</bdi>
    </p>
  );
}

function Offer({
  wolf,
  connection: c,
  signIn,
  trust,
  onRefused,
  onFinished,
}: {
  wolf: string;
  connection: Connection;
  signIn: ConnectionSignIn;
  trust: KeyTrust;
  onRefused: () => void;
  onFinished: () => void;
}): ReactNode {
  const writes = useConnectionsOnline();
  const { finishSignIn } = useConnectionWrites(wolf, useDemo());
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sealing, setSealing] = useState(false);
  const busy = sealing || finishSignIn.busy;
  const privateOrigin = signIn.privateOrigin ?? c.privateOrigin;
  const failed = c.failure !== undefined;
  const google = c.service === "google";

  const fail = (message: string) => {
    setError(message);
    focusOnShow(input.current);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const field = input.current;
    const pasted = field?.value.trim();
    if (!field || !pasted || busy || !writes || trust.state !== "ok") return;
    if (!isReturnAddress(pasted)) {
      field.focus();
      return setError(`That is not the address the sign-in ends on. It starts with http://${RETURN_HOST}. Nothing was sent.`);
    }
    field.value = "";
    setFilled(false);
    setError(null);
    setSealing(true);
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const { attemptId } = signIn;
    let sealed: string;
    try {
      const context = signInSealContext({ wolf, changeId, attemptId, connectionId: c.id, url: c.url, privateOrigin: signIn.privateOrigin });
      sealed = await seal(trust.publicKey, { ...context, key: pasted, issuedAt: Date.now() });
    } catch {
      setSealing(false);
      return fail("This browser could not seal the address, so nothing was sent. Try another browser.");
    }
    const r = await finishSignIn.run({ id: c.id, body: { attemptId, changeId, fingerprint: trust.fingerprint, sealed } });
    setSealing(false);
    if (r.ok) return onFinished();
    if (r.error.code !== "conflict") return fail(visible(refusalText(r.error)));
    onRefused();
    fail(REFUSED);
  };

  if (!mayOpen(signIn.authorizeUrl, privateOrigin))
    return (
      <Alert title="The sign-in page is not a safe address">
        <p>The service named a page that does not use https, so there is no link to it.</p>
      </Alert>
    );
  if (google && !isGooglePage(signIn.authorizeUrl))
    return (
      <Alert title="The sign-in page is not a safe address">
        <p>The page named is not Google's, so there is no link to it.</p>
      </Alert>
    );
  const run = parsed(signIn.issuer)?.host;
  const source = parsed(signIn.tokenOrigin)?.host;
  if (!run || !source)
    return (
      <Alert title="The sign-in cannot be shown safely" focus>
        <p>The service named an address that cannot be read, so there is no link to it.</p>
      </Alert>
    );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        <a href={signIn.authorizeUrl} target="_blank" rel="noopener noreferrer" className={PRIMARY}>
          {google ? "Sign in with Google ↗" : "Sign in ↗"}
        </a>
        <div className={`min-w-0 flex-1 basis-56 ${HINT}`}>
          <Site label="Sign-in page" value={new URL(signIn.authorizeUrl).host} />
          {google ? (
            <p>Pick the account that owns your Google project, and allow everything it asks for.</p>
          ) : (
            <>
              <Site label="Run by" value={run} />
              <Site label="Access comes from" value={source} />
              <p>Check that you know this site. The service chose it.</p>
            </>
          )}
        </div>
      </div>
      <p className="text-sm">After signing in, your browser shows a page that says it cannot connect. That is expected. Copy the whole address at the top.</p>
      <div aria-hidden="true" className="max-w-sm overflow-hidden rounded-xl border border-border text-xs">
        <p className="truncate border-b border-border bg-accent px-3 py-2">http://{RETURN_HOST}/?code=…</p>
        <p className="px-3 py-4 font-semibold">Unable to connect</p>
      </div>
      {trust.state === "none" ? <TrustNotice wolf={wolf} trust={trust} signIn /> : null}
      {trust.state === "ok" ? (
        <form className="flex flex-col gap-2" onSubmit={(e) => void submit(e)} noValidate>
          <label className="text-sm font-medium" htmlFor="sign-in-address">
            Address of that page
          </label>
          <div className="flex gap-2">
            <input
              id="sign-in-address"
              ref={input}
              type="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              placeholder={`http://${RETURN_HOST}/?code=…`}
              className={INPUT}
              aria-invalid={error !== null || c.failure?.reason === "wrong_address" || undefined}
              aria-describedby={error ? "sign-in-error" : failed ? "sign-in-failure" : undefined}
              onInput={(e) => setFilled(e.currentTarget.value.trim() !== "")}
            />
            <PrimaryButton busy={busy} busyText="Finishing…" disabled={!filled || !writes} onClick={() => void submit()}>
              Finish
            </PrimaryButton>
          </div>
        </form>
      ) : null}
      {error ? (
        <p id="sign-in-error" role="alert" tabIndex={-1} ref={trust.state === "ok" ? undefined : focusOnShow} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SignIn({
  wolf,
  connection: c,
  trust,
  onFinished,
  onDifferentProject,
  onEnterClient,
}: {
  wolf: string;
  connection: Connection;
  trust: KeyTrust;
  onFinished: () => void;
  onDifferentProject: () => void;
  onEnterClient: () => void;
}): ReactNode {
  const writes = useConnectionsOnline();
  const { startSignIn } = useConnectionWrites(wolf, useDemo());
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { signIn, failure, signInPending } = c;
  const connected = c.state === "connected";

  const start = async (approve?: string) => {
    const name = `${wolf}/${c.id}`;
    if (approve) approvals.set(name, approve);
    const privateOrigin = approvals.get(name) ?? c.privateOrigin;
    setError(null);
    const r = await startSignIn.run({
      id: c.id,
      body: {
        changeId: `ch-${globalThis.crypto.randomUUID()}`,
        ...(privateOrigin === new URL(c.url).origin ? { privateOrigin } : {}),
      },
    });
    if (!r.ok) return setError(visible(refusalText(r.error)));
    setRefused(null);
  };
  const button = (label: string, primary = true, approve?: string) =>
    primary ? (
      <PrimaryButton busy={startSignIn.busy} busyText="Starting…" disabled={!writes} onClick={() => void start(approve)}>
        {label}
      </PrimaryButton>
    ) : (
      <Button busy={startSignIn.busy} disabled={!writes} onClick={() => void start()}>
        {startSignIn.busy ? "Starting…" : label}
      </Button>
    );
  const permissions = c.service === "google" && failure?.reason === "wrong_permissions" ? failure.permissions : undefined;
  const noProject = c.service === "google" && failure?.reason === "address_refused" && failure.message === GOOGLE_NO_PROJECT;
  const wrongClient = c.service === "google" && failure !== undefined && signInFailureCause(failure)?.kind === "client_refused";
  const reason = failure && (noProject ? "The wolf got no Google project from the hub." : visible(signInFailureText(failure, c.service === "google")));
  const enterClient = wrongClient ? (
    <Button disabled={!writes} onClick={onEnterClient}>
      Enter the Client ID and Secret again
    </Button>
  ) : null;
  const explained = failure ? (
    <>
      {connected ? <p>{permissions ? EARLIER_STILL_WORKS : STILL_IN_USE}</p> : null}
      {permissions ? <PermissionsDiff permissions={permissions} /> : <p>{reason}</p>}
      {noProject ? (
        <Button disabled={!writes} onClick={onDifferentProject}>
          Use a different project
        </Button>
      ) : null}
      {enterClient}
    </>
  ) : null;
  const startError = error ? (
    <p role="alert" tabIndex={-1} ref={focusOnShow} className="text-sm text-destructive">
      {error}
    </p>
  ) : null;

  if (signInPending)
    return (
      <p role="status" className="text-sm">
        {signInPending === "start" ? "Asking the service how to sign in…" : "Checking your sign-in…"}
      </p>
    );
  const gone = refused !== null && !signIn;
  const stale = connected ? gone && failure !== undefined : gone || failure?.reason === "stale_sign_in";
  if (stale) {
    const said = staleSignIn(failure);
    return (
      <>
        <Alert title={said.title} focus>
          {connected ? <p>{STILL_IN_USE}</p> : null}
          <p>{said.next}</p>
          {button("Sign in again")}
        </Alert>
        {startError}
      </>
    );
  }
  if (failure?.reason === "private_network") {
    const origin = new URL(c.url).origin;
    return (
      <>
        <PrivateWarning url={c.url} sends="sign-in">
          {connected ? <p>{STILL_IN_USE}</p> : null}
          <p>To allow it, start the sign-in again.</p>
          {button("Yes, allow it", true, origin)}
        </PrivateWarning>
        {startError}
      </>
    );
  }
  if (signIn)
    return (
      <>
        {failure ? (
          <Alert id="sign-in-failure" title={failure.reason === "wrong_address" ? "Paste the address again" : "The sign-in failed."} focus>
            {explained}
          </Alert>
        ) : null}
        <Offer
          key={signIn.attemptId}
          wolf={wolf}
          connection={c}
          signIn={signIn}
          trust={trust}
          onRefused={() => setRefused(signIn.attemptId)}
          onFinished={onFinished}
        />
      </>
    );
  const revokeFailed = failure?.reason === "revoke_failed";
  return (
    <div className="flex flex-col items-start gap-2">
      {revokeFailed ? (
        <Alert title={SIGN_IN_FAILURE_TEXT.revoke_failed} focus>
          <p>To be sure, end this access at the service.</p>
        </Alert>
      ) : null}
      {failure && !revokeFailed ? (
        <Alert title={connected ? `The new sign-in did not work.${permissions ? "" : " The old one is still in use."}` : "The sign-in failed."} focus>
          {permissions || noProject ? explained : <p>{reason}</p>}
          {permissions || noProject ? null : enterClient}
          {wrongClient ? null : button("Sign in again")}
        </Alert>
      ) : connected ? (
        <>
          {gone ? (
            <p role="alert" tabIndex={-1} ref={focusOnShow} className="text-sm">
              That sign-in is over, so nothing was sent. This service is connected.
            </p>
          ) : null}
          {button("Sign in again", false)}
        </>
      ) : (
        button("Sign in")
      )}
      {startError}
    </div>
  );
}
