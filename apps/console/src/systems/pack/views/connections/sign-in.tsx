"use client";
import { seal, signInSealContext } from "@wolfpack/client/browser";
import type { Connection, ConnectionSignIn } from "@wolfpack/protocol";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useWritesEnabled } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { useHashQuery } from "../../../../shared/shell/route-seam";
import { Button } from "../../../../shared/ui/page";
import { useConnectionWrites, type KeyTrust } from "../../hooks";
import { SIGN_IN_FAILURE_TEXT } from "../../model/connections";
import { TrustNotice } from "./key-form";
import { Alert, HINT, INPUT, PRIMARY } from "./parts";

const RETURN_HOST = "127.0.0.1:47814";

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
  onStale,
  onFinished,
}: {
  wolf: string;
  connection: Connection;
  signIn: ConnectionSignIn;
  trust: KeyTrust;
  onStale: () => void;
  onFinished: () => void;
}): ReactNode {
  const writes = useWritesEnabled();
  const { finishSignIn } = useConnectionWrites(wolf, useHashQuery().get("demo"));
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sealing, setSealing] = useState(false);
  const busy = sealing || finishSignIn.busy;
  const privateOrigin = signIn.privateOrigin ?? c.privateOrigin;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const field = input.current;
    const pasted = field?.value.trim();
    if (!field || !pasted || busy || !writes || trust.state !== "ok") return;
    if (!isReturnAddress(pasted)) return setError(`That is not the address the sign-in ends on. It starts with http://${RETURN_HOST}. Nothing was sent.`);
    field.value = "";
    setFilled(false);
    setError(null);
    if (Date.parse(signIn.expiresAt) <= Date.now()) return onStale();
    setSealing(true);
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const { attemptId } = signIn;
    let sealed: string;
    try {
      const context = signInSealContext({ wolf, changeId, attemptId, connectionId: c.id, url: c.url, privateOrigin: signIn.privateOrigin });
      sealed = await seal(trust.publicKey, { ...context, key: pasted, issuedAt: Date.now() });
    } catch {
      setSealing(false);
      return setError("This browser could not seal the address, so nothing was sent. Try another browser.");
    }
    const r = await finishSignIn.run({ id: c.id, body: { attemptId, changeId, fingerprint: trust.fingerprint, sealed } });
    setSealing(false);
    if (r.ok) return onFinished();
    if (r.error.code === "conflict") return onStale();
    setError(refusalText(r.error));
  };

  if (!mayOpen(signIn.authorizeUrl, privateOrigin))
    return (
      <Alert title="The sign-in page is not a safe address">
        <p>The service named a page that does not use https, so there is no link to it.</p>
      </Alert>
    );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        <a href={signIn.authorizeUrl} target="_blank" rel="noopener noreferrer" className={PRIMARY}>
          Sign in ↗
        </a>
        <div className={`min-w-0 flex-1 basis-56 ${HINT}`}>
          <Site label="Sign-in page" value={new URL(signIn.authorizeUrl).host} />
          <Site label="Run by" value={signIn.issuer} />
          <Site label="Access comes from" value={new URL(signIn.tokenOrigin).host} />
          <p>Check that you know this site. The service chose it.</p>
        </div>
      </div>
      <p className="text-sm">After signing in you see this page. That is expected. Copy the whole address at the top.</p>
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
              onInput={(e) => setFilled(e.currentTarget.value.trim() !== "")}
            />
            <button type="button" onClick={() => void submit()} disabled={!filled || busy || !writes} className={PRIMARY}>
              Finish
            </button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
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
}: {
  wolf: string;
  connection: Connection;
  trust: KeyTrust;
  onFinished: () => void;
}): ReactNode {
  const writes = useWritesEnabled();
  const { startSignIn } = useConnectionWrites(wolf, useHashQuery().get("demo"));
  const [staleAttempt, setStaleAttempt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { signIn, failure, signInPending } = c;
  const attemptId = signIn?.attemptId;
  const expiresAt = signIn?.expiresAt;

  useEffect(() => {
    if (!attemptId || !expiresAt) return;
    const left = Math.min(Date.parse(expiresAt) - Date.now(), 2_000_000_000);
    const t = setTimeout(() => setStaleAttempt(attemptId), Math.max(left, 0));
    return () => clearTimeout(t);
  }, [attemptId, expiresAt]);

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
    if (!r.ok) return setError(refusalText(r.error));
    setStaleAttempt(null);
  };
  const button = (label: string, primary = true, approve?: string) =>
    primary ? (
      <button type="button" onClick={() => void start(approve)} disabled={!writes || startSignIn.busy} className={PRIMARY}>
        {label}
      </button>
    ) : (
      <Button busy={startSignIn.busy} disabled={!writes} onClick={() => void start()}>
        {label}
      </Button>
    );
  const startError = error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;

  if (signInPending)
    return (
      <p role="status" className="text-sm">
        {signInPending === "start" ? "Asking the service how to sign in…" : "Checking your sign-in…"}
      </p>
    );
  const stale = (staleAttempt !== null && (!signIn || attemptId === staleAttempt)) || failure?.reason === "stale_sign_in";
  if (stale)
    return (
      <>
        <Alert title="That address is from an older sign-in.">
          <p>Sign in again, then paste the new address.</p>
          {button("Sign in again")}
        </Alert>
        {startError}
      </>
    );
  if (failure?.reason === "private_network") {
    const origin = new URL(c.url).origin;
    return (
      <>
        <Alert title="This service is on your own network. This wolf will be able to send requests to it.">
          <p className="[overflow-wrap:anywhere]">
            <bdi>{origin}</bdi>
          </p>
          {new URL(c.url).protocol === "http:" ? <p>This address uses plain http, so the sign-in travels unencrypted.</p> : null}
          <p>To allow it, start the sign-in again.</p>
          {button("Yes, allow it", true, origin)}
        </Alert>
        {startError}
      </>
    );
  }
  if (signIn)
    return (
      <>
        {failure ? (
          <Alert title={failure.reason === "wrong_address" ? "Paste the address again" : "The sign-in failed."}>
            <p>{SIGN_IN_FAILURE_TEXT[failure.reason]}</p>
          </Alert>
        ) : null}
        <Offer
          key={signIn.attemptId}
          wolf={wolf}
          connection={c}
          signIn={signIn}
          trust={trust}
          onStale={() => setStaleAttempt(signIn.attemptId)}
          onFinished={onFinished}
        />
      </>
    );
  const revokeFailed = failure?.reason === "revoke_failed";
  return (
    <div className="flex flex-col items-start gap-2">
      {revokeFailed ? (
        <Alert title={SIGN_IN_FAILURE_TEXT.revoke_failed}>
          <p>To be sure, end this access at the service.</p>
        </Alert>
      ) : null}
      {failure && !revokeFailed ? (
        <Alert title={c.state === "connected" ? "The new sign-in did not work. The old one is still in use." : "The sign-in failed."}>
          <p>{SIGN_IN_FAILURE_TEXT[failure.reason]}</p>
          {button("Sign in again")}
        </Alert>
      ) : c.state === "connected" ? (
        button("Sign in again", false)
      ) : (
        button("Sign in")
      )}
      {startError}
    </div>
  );
}
