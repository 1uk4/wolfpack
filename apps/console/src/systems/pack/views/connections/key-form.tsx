"use client";
import { connectionSealContext, seal } from "@wolfpack/client/browser";
import { KeyHeaderSchema, type ConnectionKind } from "@wolfpack/protocol";
import { helperKeySealContext } from "@wolfpack/protocol/helper";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useWritesEnabled } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { goTo } from "../../../../shared/shell/route-seam";
import { Button, ConfirmButton } from "../../../../shared/ui/page";
import { helperKnown, markHeld, wasHeld, type HelperTrust, type KeyTrust } from "../../connection-trust";
import { useConnection, useConnectionWrites } from "../../hooks";
import { recall, remember } from "../../model/connections";
import {
  HELPER_LIMITS,
  keyCodeName,
  keyProblem,
  notSaved,
  ownKeyCode,
  PROMISE_ADMIN,
  PROMISE_WIDER,
  serviceKind,
  shownAddress,
  visible,
} from "../../model/helper";
import { HelperChanged, HelperIdentity } from "./helper";
import { useDemo } from "./demo";
import { Alert, HINT, INPUT, LinkButton, NotProtected, PRIMARY, PrivateWarning } from "./parts";

export interface KeyTarget {
  id?: string;
  service: ConnectionKind;
  name: string;
  url: string;
  keyHeader: string;
  privateOrigin?: string;
  /** Where an existing connection's key is kept. Absent for a new one: the owner chooses. */
  runsOn?: "wolfd" | "helper";
  readableByWolf?: boolean;
  movedFrom?: string;
}

function PlacePicker({
  wolf,
  inHelper,
  wolfOnly,
  choose,
}: {
  wolf: string;
  inHelper: boolean | null;
  wolfOnly: boolean;
  choose: (helper: boolean) => void;
}): ReactNode {
  const option = (helper: boolean, label: string, means: string) => (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 py-1 text-sm">
      <input type="radio" name="key-place" className="size-4 shrink-0" checked={inHelper === helper} onChange={() => choose(helper)} />
      <span>
        {label}
        <span className={`block ${HINT}`}>{means}</span>
      </span>
    </label>
  );
  return (
    <fieldset className="flex flex-col">
      <legend className="text-sm font-medium">Where the key is kept</legend>
      {wolfOnly ? null : option(true, "In the locked helper", "Kept outside the wolf's account. You confirm it on the computer.")}
      {option(false, `With ${wolf}`, "Works at once. The wolf's account can read the key.")}
    </fieldset>
  );
}

function HelperNote({ url }: { url: string }): ReactNode {
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
      <p>{PROMISE_WIDER}</p>
      <p>{PROMISE_ADMIN}</p>
      <p>{HELPER_LIMITS[0]}</p>
      <p className={`${HINT} [overflow-wrap:anywhere]`}>
        After you send it, confirm it on the computer. Only <bdi>{new URL(url).origin}</bdi> gets the key.
      </p>
    </div>
  );
}

const NO_CLEAR_ANSWER: ReadonlySet<string> = new Set(["timeout", "bad_response", "server_error", "unavailable", "machine_timeout"]);

const UNCLEAR = "No clear answer came back, so it may have been saved. The list was reloaded: check it before you try again.";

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
  helper,
  target,
  back,
  done,
}: {
  wolf: string;
  trust: KeyTrust;
  helper: HelperTrust;
  target: KeyTarget;
  back: string;
  done: (id: string) => string;
}): ReactNode {
  const writes = useWritesEnabled();
  const demo = useDemo();
  const { create, replaceKey } = useConnectionWrites(wolf, demo);
  // undefined: not chosen yet. null: what was chosen no longer holds.
  const [choice, setChoice] = useState<boolean | null>();
  const [ownNetwork, setOwnNetwork] = useState(false);
  const [compare, setCompare] = useState<{ who?: string; moved: boolean }>({ moved: false });
  const input = useRef<HTMLInputElement>(null);
  const justCompared = useRef(false);
  const [filledFor, setFilledFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sealing, setSealing] = useState(false);
  const [header, setHeader] = useState("");
  const typed = header.trim();
  const chosen = KeyHeaderSchema.safeParse(typed || target.keyHeader);
  const keyHeader = chosen.success && chosen.data.toLowerCase() === "authorization" ? "Authorization" : chosen.data;
  const added = target.id === undefined && target.movedFrom === undefined;
  const editable = added && target.service === "other";
  const busy = sealing || create.busy || replaceKey.busy;
  const dropped = helper.state === "none" && helperKnown(demo, wolf);
  const downgraded = target.id !== undefined && target.runsOn !== "helper" && wasHeld(demo, wolf, target.id);
  const fixed = downgraded || target.runsOn === "helper";
  const offered = !fixed && (dropped || (target.id === undefined && helper.state !== "none"));
  const picked = choice !== undefined ? choice : dropped ? null : true;
  const unchosen = offered && picked === null;
  const inHelper = target.runsOn === "helper" || (offered && picked === true);
  const who = inHelper && helper.state === "new" ? `${helper.fingerprint} ${helper.user}` : undefined;
  if (who && who !== compare.who) setCompare({ who, moved: compare.who !== undefined });
  if (!inHelper && compare.who) setCompare({ moved: false });
  // The helper takes a private address only with the owner's approval, and plain http only with it.
  const ownOrigin = inHelper && editable;
  const privateOrigin = target.privateOrigin ?? (ownOrigin && ownNetwork ? new URL(target.url).origin : undefined);
  const needsApproval = inHelper && new URL(target.url).protocol === "http:" && privateOrigin === undefined;
  const ready = !downgraded && !unchosen && (inHelper ? helper.state === "ok" && !needsApproval : trust.state === "ok");
  const holder = inHelper
    ? helper.state === "ok"
      ? `helper ${helper.publicKey} ${helper.user} ${helper.hostId}`
      : undefined
    : trust.state === "ok"
      ? `wolf ${trust.publicKey}`
      : undefined;
  const recipient =
    unchosen || !holder ? undefined : `${holder} ${JSON.stringify([target.service, target.url, target.keyHeader, target.privateOrigin, target.movedFrom])}`;
  const empty = () => {
    if (input.current) input.current.value = "";
    setFilledFor(null);
  };
  const fill = (value: string) => setFilledFor(value.trim() && recipient ? recipient : null);
  const moved = () => {
    empty();
    setChoice(null);
    setError(`Where the key would go has changed, so the field was emptied. ${offered ? "Choose again." : "Check, then type the key again."}`);
  };
  useEffect(() => {
    if (filledFor !== null && filledFor !== recipient) moved();
  });

  useEffect(() => {
    if (!justCompared.current || !input.current) return;
    justCompared.current = false;
    input.current.focus();
  });

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const field = input.current;
    const key = field?.value.trim();
    if (!field || !key || !keyHeader || busy || !writes || !ready || filledFor === null) return;
    if (filledFor !== recipient) return moved();
    const problem = inHelper ? keyProblem(key) : null;
    if (problem) {
      empty();
      return setError(problem);
    }
    const sealTo = inHelper
      ? helper.state === "ok"
        ? { publicKey: helper.publicKey, fingerprint: helper.keyFingerprint }
        : undefined
      : trust.state === "ok"
        ? trust
        : undefined;
    if (!sealTo) return;
    empty();
    setError(null);
    setSealing(true);
    const id = target.id ?? `cn-${globalThis.crypto.randomUUID()}`;
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const { url } = target;
    const service = inHelper && target.id === undefined ? serviceKind(target.service, url) : target.service;
    const movedFromWolf = inHelper && (target.readableByWolf || target.movedFrom) ? (true as const) : undefined;
    let sealed: string;
    let code: string | undefined;
    try {
      const context =
        inHelper && helper.state === "ok"
          ? helperKeySealContext({
              hostId: helper.hostId,
              user: helper.user,
              changeId,
              service: id,
              serviceKind: service,
              address: url,
              header: keyHeader,
              privateOrigin,
              movedFromWolf,
            })
          : connectionSealContext({ wolf, changeId, connectionId: id, url, keyHeader, privateOrigin });
      sealed = await seal(sealTo.publicKey, { ...context, key, issuedAt: Date.now() });
      if (inHelper) code = await ownKeyCode(sealed);
    } catch {
      setSealing(false);
      return setError("This browser could not seal the key, so nothing was sent. Try another browser.");
    }
    // An answer read while this form was open, here or in another tab, may have named the helper.
    if (!inHelper && wasHeld(demo, wolf, id)) return setSealing(false);
    if (helper.state === "none" && !dropped && helperKnown(demo, wolf)) {
      setSealing(false);
      return setError("A locked helper is known for this wolf now, so nothing was sent. Choose where the key is kept.");
    }
    // Remembered before sending: a lost reply must not lose the code, or let the key go to the wolf later.
    const codeName = keyCodeName(demo, wolf, id);
    const older = recall(codeName);
    if (code) {
      markHeld(demo, wolf, id, helper.state === "ok" ? helper.user : "");
      remember(codeName, code);
    }
    const delivery = {
      changeId,
      sealed,
      fingerprint: sealTo.fingerprint,
      ...(privateOrigin ? { privateOrigin } : {}),
    };
    const r = target.id
      ? await replaceKey.run({ id, body: { ...delivery, ...(movedFromWolf ? { movedFromWolf } : {}) } })
      : await create.run({
          id,
          service,
          name: target.name,
          url,
          keyHeader,
          ...(inHelper ? { runsOn: "helper" as const } : {}),
          ...(target.movedFrom ? { movedFrom: target.movedFrom } : {}),
          ...delivery,
        });
    setSealing(false);
    if (r.ok) {
      if (target.movedFrom) markHeld(demo, wolf, target.movedFrom, helper.state === "ok" ? helper.user : "");
      return goTo(done(id));
    }
    const unclear = NO_CLEAR_ANSWER.has(r.error.code) || r.error.message === "that change id has been used";
    if (code && older && !unclear) remember(codeName, older);
    if (inHelper && unclear) return setError(UNCLEAR);
    if (r.error.code !== "conflict") return setError(visible(refusalText(r.error)));
    setError(inHelper ? notSaved(r.error.message) : CONFLICT);
  };

  const picker = offered ? (
    <PlacePicker
      wolf={wolf}
      inHelper={unchosen ? null : inHelper}
      wolfOnly={target.id !== undefined}
      choose={(to) => {
        empty();
        setError(null);
        setChoice(to);
      }}
    />
  ) : null;
  const alert = error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
  const gone = dropped && !fixed ? <Alert title="The hub no longer names the locked helper this browser knows." /> : null;
  if (downgraded || unchosen || (inHelper ? helper.state !== "ok" : trust.state !== "ok"))
    return (
      <>
        {gone}
        {picker}
        {downgraded ? (
          <Alert title="The hub now says the wolf holds this key">
            <p>This browser remembers that the locked helper held it, so no key is sent to {wolf}. Disconnect this service and add it again.</p>
          </Alert>
        ) : unchosen ? (
          <p className="text-sm">Choose where the key is kept.</p>
        ) : !inHelper ? (
          <TrustNotice wolf={wolf} trust={trust} />
        ) : helper.state === "changed" ? (
          <HelperChanged helper={helper} />
        ) : helper.state === "new" ? (
          <HelperIdentity helper={helper} moved={compare.moved} compared={() => (justCompared.current = true)} />
        ) : helper.state === "none" ? (
          <p className="text-sm">The hub does not name the helper now, so no key can be sent to it. Check the hub and the helper, then try again.</p>
        ) : null}
        {alert}
        <div>
          <LinkButton href={back}>Back</LinkButton>
        </div>
      </>
    );
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
      {gone}
      {picker}
      {inHelper && helper.state === "ok" ? <HelperIdentity helper={helper} /> : null}
      {privateOrigin ? <PrivateWarning url={target.url} /> : null}
      {ownOrigin ? (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" checked={ownNetwork} onChange={(e) => setOwnNetwork(e.target.checked)} />
          This service is on my own network
        </label>
      ) : null}
      {inHelper && target.id && target.service === "other" && !target.privateOrigin ? (
        <p className={HINT}>On your own network? Disconnect and add it again. A new key can't change that.</p>
      ) : null}
      {needsApproval ? <p className="text-sm">A plain http address works only for a service on your own network.</p> : null}
      <p className="text-sm [overflow-wrap:anywhere]">
        The key will be sent to <bdi>{shownAddress(target.url)}</bdi>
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
          onInput={(e) => fill(e.currentTarget.value)}
        />
        {typeof navigator !== "undefined" && navigator.clipboard?.readText ? (
          <Button
            label="Paste Key"
            onClick={() =>
              void navigator.clipboard.readText().then(
                (v) => {
                  if (!input.current) return;
                  input.current.value = v.trim();
                  fill(v);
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
      {added ? null : <p className="text-sm [overflow-wrap:anywhere]">Header name: {visible(target.keyHeader)}</p>}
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
      ) : added ? (
        <p className={HINT}>Everything starts off. You choose what {wolf} may do after it connects.</p>
      ) : null}
      {inHelper ? <HelperNote url={target.url} /> : <NotProtected />}
      {alert}
      <div className="flex flex-wrap justify-between gap-2">
        <LinkButton href={back}>Back</LinkButton>
        <button type="button" onClick={() => void submit()} disabled={filledFor === null || !keyHeader || busy || !writes || !ready} className={PRIMARY}>
          {target.movedFrom ? (busy ? "Moving…" : "Move") : busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    </form>
  );
}
