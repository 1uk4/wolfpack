"use client";
import { connectionSealContext, seal } from "@wolfpack/client/browser";
import type { ConnectionKind } from "@wolfpack/protocol";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useWritesEnabled } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { goTo, useHashQuery } from "../../../../shared/shell/route-seam";
import { Button, ConfirmButton } from "../../../../shared/ui/page";
import { useConnectionWrites, type KeyTrust } from "../../hooks";
import { Alert, HINT, INPUT, LinkButton, NotProtected, PRIMARY } from "./parts";

export interface KeyTarget {
  id?: string;
  service: ConnectionKind;
  name: string;
  url: string;
  keyHeader: string;
  privateOrigin?: string;
}

const CONFLICT =
  "Not saved. The wolf's key changed, or this change was already used, or the service is being disconnected. The page was reloaded: check it, then enter the key again.";

export function TrustNotice({ wolf, trust }: { wolf: string; trust: KeyTrust }): ReactNode {
  if (trust.state === "none")
    return (
      <Alert title="The wolf has not registered a key yet">
        <p>{wolf} must be online and updated before you can add a service or save a key.</p>
      </Alert>
    );
  if (trust.state !== "changed") return null;
  return (
    <Alert title={`${wolf}'s key has changed`}>
      <p>
        This browser remembers a different key for {wolf}, so nothing is saved to it. The wolf may have been reinstalled. Or something is wrong: something
        between you and the wolf may be trying to receive your service keys. New fingerprint: {trust.fingerprint}.
      </p>
      <p>Accept it only if you know why it changed.</p>
      <ConfirmButton label="Trust the new key" confirmLabel="Confirm: trust the new key" onConfirm={trust.accept} />
    </Alert>
  );
}

export function KeyForm({
  wolf,
  trust,
  target,
  back,
  done,
}: {
  wolf: string;
  trust: KeyTrust;
  target: KeyTarget;
  back: string;
  done: (id: string) => string;
}): ReactNode {
  const writes = useWritesEnabled();
  const { create, replaceKey } = useConnectionWrites(wolf, useHashQuery().get("demo"));
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sealing, setSealing] = useState(false);
  const busy = sealing || create.busy || replaceKey.busy;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const field = input.current;
    const key = field?.value.trim();
    if (!field || !key || busy || !writes || trust.state !== "ok") return;
    field.value = "";
    setFilled(false);
    setError(null);
    setSealing(true);
    const id = target.id ?? `cn-${globalThis.crypto.randomUUID()}`;
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const { url, keyHeader, privateOrigin } = target;
    let sealed: string;
    try {
      const context = connectionSealContext({ wolf, changeId, connectionId: id, url, keyHeader, privateOrigin });
      sealed = await seal(trust.publicKey, { ...context, key, issuedAt: Date.now() });
    } catch {
      setSealing(false);
      return setError("This browser could not seal the key, so nothing was sent. Try another browser.");
    }
    const delivery = { changeId, sealed, fingerprint: trust.fingerprint, ...(privateOrigin ? { privateOrigin } : {}) };
    const r = target.id
      ? await replaceKey.run({ id, body: delivery })
      : await create.run({ id, service: target.service, name: target.name, url, keyHeader, ...delivery });
    setSealing(false);
    if (r.ok) return goTo(done(id));
    setError(r.error.code === "conflict" ? CONFLICT : refusalText(r.error));
  };

  if (trust.state !== "ok")
    return (
      <>
        <TrustNotice wolf={wolf} trust={trust} />
        <div>
          <LinkButton href={back}>Back</LinkButton>
        </div>
      </>
    );
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
      <p className="text-sm [overflow-wrap:anywhere]">
        The key will be sent to <bdi>{target.url}</bdi>
      </p>
      <label className="text-sm font-medium" htmlFor="service-key">
        Key
      </label>
      <div className="flex gap-2">
        <input
          id="service-key"
          ref={input}
          type="password"
          autoComplete="off"
          maxLength={4096}
          placeholder="Paste the key here"
          className={INPUT}
          onInput={(e) => setFilled(e.currentTarget.value.trim() !== "")}
        />
        {typeof navigator !== "undefined" && navigator.clipboard?.readText ? (
          <Button
            label="Paste Key"
            onClick={() =>
              void navigator.clipboard.readText().then(
                (v) => {
                  if (!input.current) return;
                  input.current.value = v.trim();
                  setFilled(v.trim() !== "");
                },
                () => setError("The browser did not allow reading the clipboard. Paste into the field instead."),
              )
            }
          >
            Paste
          </Button>
        ) : null}
      </div>
      <p className={HINT}>Use a read-only or limited key. The key is hidden and will not be shown again. To change it, paste a new one.</p>
      <p className={HINT}>Everything starts off. You choose what {wolf} may do after it connects.</p>
      <NotProtected />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <LinkButton href={back}>Back</LinkButton>
        <button type="button" onClick={() => void submit()} disabled={!filled || busy || !writes} className={PRIMARY}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    </form>
  );
}
