"use client";
import { connectionSealContext, seal } from "@wolfpack/client/browser";
import { KeyHeaderSchema, type ConnectionKind } from "@wolfpack/protocol";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useWritesEnabled } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { goTo } from "../../../../shared/shell/route-seam";
import { Button, ConfirmButton } from "../../../../shared/ui/page";
import { useConnection, useConnectionWrites, type KeyTrust } from "../../hooks";
import { useDemo } from "./demo";
import { Alert, HINT, INPUT, LinkButton, NotProtected, PRIMARY, PrivateWarning } from "./parts";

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

export function TrustNotice({ wolf, trust, signIn }: { wolf: string; trust: KeyTrust; signIn?: boolean }): ReactNode {
  if (signIn && trust.state === "none")
    return (
      <Alert title="The wolf is not ready yet">
        <p>{wolf} must be online and updated before you can finish a sign-in.</p>
      </Alert>
    );
  if (signIn && trust.state === "changed")
    return (
      <Alert title={`${wolf}'s fingerprint has changed`}>
        <p>
          This browser remembers a different fingerprint for {wolf}, so nothing is sent to it. The wolf may have been reinstalled. Or something is wrong:
          something between you and the wolf may be trying to receive your sign-ins. New fingerprint: {trust.fingerprint}.
        </p>
        <p>Accept it only if you know why it changed.</p>
        <ConfirmButton label="Trust the new fingerprint" confirmLabel="Confirm: trust the new fingerprint" onConfirm={trust.accept} />
      </Alert>
    );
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

function ReplacedHint({ wolf, id }: { wolf: string; id: string }): ReactNode {
  const tools = useConnection(wolf, id, useDemo()).data?.tools;
  return tools?.some((t) => t.mode !== "off") ? <p className={HINT}>Tools you already switched on stay switched on with the new key.</p> : null;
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
  const { create, replaceKey } = useConnectionWrites(wolf, useDemo());
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sealing, setSealing] = useState(false);
  const [header, setHeader] = useState("");
  const typed = header.trim();
  const chosen = KeyHeaderSchema.safeParse(typed || target.keyHeader);
  const keyHeader = chosen.success && chosen.data.toLowerCase() === "authorization" ? "Authorization" : chosen.data;
  const editable = target.id === undefined && target.service === "other";
  const busy = sealing || create.busy || replaceKey.busy;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const field = input.current;
    const key = field?.value.trim();
    if (!field || !key || !keyHeader || busy || !writes || trust.state !== "ok") return;
    field.value = "";
    setFilled(false);
    setError(null);
    setSealing(true);
    const id = target.id ?? `cn-${globalThis.crypto.randomUUID()}`;
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const { url, privateOrigin } = target;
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
      {target.privateOrigin ? <PrivateWarning url={target.url} /> : null}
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
      {editable ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm">Advanced</summary>
          <label className="flex flex-col gap-1.5 text-sm font-medium" htmlFor="service-key-header">
            Header name (optional)
            <input
              id="service-key-header"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Authorization"
              value={header}
              onInput={(e) => setHeader(e.currentTarget.value)}
              className={`${INPUT} flex-none`}
            />
          </label>
        </details>
      ) : null}
      {target.id ? <p className="text-sm [overflow-wrap:anywhere]">Header name: {target.keyHeader}</p> : null}
      {keyHeader ? (
        <p className={`${HINT} [overflow-wrap:anywhere]`}>
          {keyHeader === "Authorization" ? "Sent as Authorization: Bearer <key>." : `Sent as ${keyHeader}: <key>, with nothing added.`}
        </p>
      ) : (
        <p role="alert" className="text-sm text-destructive">
          Use up to 64 letters, digits and hyphens. Some names, such as Host and Cookie, are reserved.
        </p>
      )}
      <p className={HINT}>Use a read-only or limited key. The key is hidden and will not be shown again. To change it, paste a new one.</p>
      {target.id ? (
        <ReplacedHint wolf={wolf} id={target.id} />
      ) : (
        <p className={HINT}>Everything starts off. You choose what {wolf} may do after it connects.</p>
      )}
      <NotProtected />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <LinkButton href={back}>Back</LinkButton>
        <button type="button" onClick={() => void submit()} disabled={!filled || !keyHeader || busy || !writes} className={PRIMARY}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    </form>
  );
}
