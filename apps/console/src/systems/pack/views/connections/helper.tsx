"use client";
// What the console says about a connection whose key the locked helper holds. It never says "Protected", whatever the hub claims.
import type { Connection, ListConnectionsResponse } from "@wolfpack/protocol";
import { ChevronRight, Copy } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { copyText } from "../../../../shared/ui/markdown/blocks";
import { Chip, ConfirmButton } from "../../../../shared/ui/page";
import type { HelperTrust } from "../../connection-trust";
import { recall } from "../../model/connections";
import {
  askAgain,
  KEPT_OUTSIDE,
  blockName,
  EARLIER_ACCESS,
  HELPER_LIMITS,
  helperUnreadable,
  keyCodeName,
  maybeHeld,
  orphaned,
  ownSetupWaits,
  PROMISE_ADMIN,
  PROMISE_WIDER,
  READABLE_LABEL,
  reasonText,
  refusalOf,
  refusalTitle,
  earlierKeyInUse,
  REMOVE_COMMAND,
  REPLACED_COMMAND,
  shownTime,
  STATUS_COMMAND,
  visible,
} from "../../model/helper";
import { Alert, HINT } from "./parts";

export const More = ({ title, children }: { title: string; children: ReactNode }): ReactNode => (
  <details className="group w-full">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden className="size-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      {title}
    </summary>
    <div className="flex flex-col gap-1 pb-1 text-xs [overflow-wrap:anywhere]">{children}</div>
  </details>
);

const Fingerprint = ({ value }: { value: string }): ReactNode => (
  <code>
    {value.split(/(?<=-)/).map((group, i) => (
      <Fragment key={i}>
        <span className="whitespace-nowrap">{group}</span>
        <wbr />
      </Fragment>
    ))}
  </code>
);

function WhereToRead({ user }: { user: string }): ReactNode {
  return (
    <>
      <p>On the computer, as root, run:</p>
      <span className="flex items-center gap-2">
        <code className="min-w-0 flex-1 rounded-md bg-accent px-2 py-1 text-xs [overflow-wrap:anywhere]">{STATUS_COMMAND}</code>
        <button
          type="button"
          aria-label="Copy command"
          onClick={() => void copyText(STATUS_COMMAND)}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-accent md:size-8"
        >
          <Copy aria-hidden className="size-4" />
        </button>
      </span>
      <p>Compare with the line that begins “The helper's key fingerprint:”.</p>
      <p>Compare the fingerprint, and check that Linux user {visible(user)} is in the same line.</p>
    </>
  );
}

export function HelperChanged({ helper }: { helper: HelperTrust }): ReactNode {
  if (helper.state !== "changed") return null;
  return (
    <Alert title="The locked helper has changed">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 [overflow-wrap:anywhere]">
        {[
          { label: "Remembered", ...helper.before },
          { label: "Now", fingerprint: helper.fingerprint, user: helper.user },
        ].map((row) => (
          <Fragment key={row.label}>
            <dt>{row.label}</dt>
            <dd>
              <Fingerprint value={visible(row.fingerprint)} />
              <span className="block">Linux user {visible(row.user)}</span>
            </dd>
          </Fragment>
        ))}
      </dl>
      <p>No key is sent to it.</p>
      <WhereToRead user={helper.user} />
      <p>
        Accept it only if the helper was set up again, and the fingerprint is the one shown on the computer. The old helper may still hold keys: remove them
        there.
      </p>
      <ConfirmButton
        key={`${helper.fingerprint} ${helper.user}`}
        label="Trust the new helper"
        confirmLabel="Confirm: trust the new helper"
        onConfirm={helper.accept}
      />
    </Alert>
  );
}

export function HelperIdentity({
  helper,
  compared,
  moved,
}: {
  helper: Extract<HelperTrust, { state: "new" | "ok" }>;
  compared?: () => void;
  moved?: boolean;
}): ReactNode {
  if (helper.state === "ok")
    return (
      <div className={HINT}>
        <p className="[overflow-wrap:anywhere]">Same helper as before (Linux user {visible(helper.user)}).</p>
        <More title="Helper fingerprint">
          <p>
            <Fingerprint value={helper.fingerprint} />
          </p>
        </More>
      </div>
    );
  const who = (
    <>
      Locked helper for Linux user <b>{visible(helper.user)}</b>, fingerprint <Fingerprint value={helper.fingerprint} />
    </>
  );
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm [overflow-wrap:anywhere]">
      {moved ? <p role="alert">The fingerprint changed while you were comparing. Compare again.</p> : null}
      <p>{who}.</p>
      <p>This browser can't check this by itself. Compare it with the computer before you type a key.</p>
      <WhereToRead user={helper.user} />
      <label className="flex min-h-11 cursor-pointer items-center gap-2">
        <input
          key={`${helper.fingerprint} ${helper.user}`}
          type="checkbox"
          className="size-5"
          checked={false}
          onChange={() => {
            compared?.();
            helper.pin();
          }}
        />
        It matches the computer
      </label>
    </div>
  );
}

type Enrolled = NonNullable<ListConnectionsResponse["helper"]>;

function StopHelper({ lead, host, which }: { lead: string; host: string; which: string }): ReactNode {
  return (
    <p>
      {lead}, on the hub run <code>hubd helper list --data-dir &lt;dir&gt;</code>, find the helper of this computer (<code>host={visible(host)}</code>) {which},
      then run <code>hubd helper revoke &lt;id&gt; --data-dir &lt;dir&gt;</code>.
    </p>
  );
}

export function HelperNews({ enrolled, matched, children }: { enrolled: Enrolled; matched?: boolean; children?: ReactNode }): ReactNode {
  const { keyChanged, pendingEnrolment: next } = enrolled;
  const own = ownSetupWaits(enrolled);
  return (
    <>
      {keyChanged ? (
        <Alert title="This helper has a new key">
          <p>{matched ? "" : "Compare its fingerprint with the computer before you type a key. "}If you did not set it up again, type no key.</p>
          {children}
          <StopHelper
            lead="To stop a helper you did not set up"
            host={enrolled.hostId}
            which={`that is not marked “not in force”${next && !own ? " and not marked “waiting for its first call”" : ""}`}
          />
        </Alert>
      ) : null}
      {next ? (
        <Alert title={own ? "This helper has not contacted the hub yet" : "A new helper setup waits for its first contact"}>
          <p>
            It was set up {shownTime(next.enrolledAt)}.{!own && next.keyChanged ? " It has a different key." : ""}
          </p>
          <p>If you did not do this, type no key and check the computer.</p>
          <StopHelper lead="To stop it" host={enrolled.hostId} which="“waiting for its first call”" />
          <p>If the list no longer shows it as waiting, reload this page: it is in force now.</p>
        </Alert>
      ) : null}
    </>
  );
}

function HelperBox({ helper, enrolled }: { helper: HelperTrust; enrolled: Enrolled }): ReactNode {
  return (
    <>
      <HelperNews enrolled={enrolled} matched={helper.state === "ok"}>
        {helper.state === "new" ? (
          <>
            <p>
              <Fingerprint value={helper.fingerprint} />
            </p>
            <WhereToRead user={helper.user} />
          </>
        ) : null}
      </HelperNews>
      <div className="flex flex-col gap-1 rounded-xl border border-border px-3.5 py-3 text-sm [overflow-wrap:anywhere]">
        <b>Locked helper</b>
        <p>
          Set up {shownTime(enrolled.enrolledAt)} for: {enrolled.wolves.map(visible).join(", ")}.
        </p>
      </div>
    </>
  );
}

export function HelperList({
  helper,
  enrolled,
  connections,
  pendingBlocks,
}: {
  helper: HelperTrust;
  enrolled: ListConnectionsResponse["helper"];
  connections: Connection[];
  pendingBlocks: ListConnectionsResponse["pendingBlocks"];
}): ReactNode {
  const waiting = connections.filter((c) => c.waiting).length;
  return (
    <>
      <HelperChanged helper={helper} />
      {enrolled ? <HelperBox helper={helper} enrolled={enrolled} /> : null}
      {waiting ? (
        <p role="status" className="text-sm">
          {waiting === 1 ? "1 connection waits" : `${waiting} connections wait`} for confirmation on the computer. Open {waiting === 1 ? "it" : "each one"} to
          compare.
        </p>
      ) : null}
      {pendingBlocks ? (
        <div role="status" className="flex flex-col gap-1 rounded-xl border border-border px-3.5 py-3 text-sm [overflow-wrap:anywhere]">
          <b>Some blocks are not in force yet</b>
          {pendingBlocks.added.length ? <p>Not blocked yet, so a wolf may still be able to use: {pendingBlocks.added.map(blockName).join(", ")}</p> : null}
          {pendingBlocks.removed.length ? <p>Still blocked: {pendingBlocks.removed.map(blockName).join(", ")}</p> : null}
          {pendingBlocks.failed ? <p>The helper did not apply the list. Save the pack's blocks again to ask again.</p> : null}
        </div>
      ) : null}
      {helper.state !== "none" || connections.some((c) => c.runsOn === "helper") ? (
        <div>
          <p className={HINT}>
            {PROMISE_WIDER} {PROMISE_ADMIN}
          </p>
          <More title="Limits">
            <p>{HELPER_LIMITS[0]}</p>
            <p>{HELPER_LIMITS.at(-1)}</p>
          </More>
        </div>
      ) : null}
    </>
  );
}

function RemoveThere({ user, id }: { user: string | undefined; id: string }): ReactNode {
  return (
    <Alert title="The computer may still hold the key">
      <p>Remove it there. Log in as an administrator, become root, and run:</p>
      <code className="max-w-full rounded-md bg-accent px-2 py-1 text-xs [overflow-wrap:anywhere]">
        {REMOVE_COMMAND} {user ? visible(user) : "<linux user>"} {visible(id)}
      </code>
      <p>Then revoke the key at the service: that is the sure way.</p>
    </Alert>
  );
}

function KeyCheck({ connection: c, wolf, demo }: { connection: Connection; wolf: string; demo: string | null }): ReactNode {
  const own = recall(keyCodeName(demo, wolf, c.id));
  if (c.keyCode === undefined) return <p>Sent, waiting for the computer.</p>;
  if (c.keyCode !== own)
    return (
      <>
        <p>Typed on another device, so it can't be checked here. Check it there, or type the key again.</p>
        <p>If you typed the key in this browser just now, or typed none on another device, reject the change on the computer and don't confirm it.</p>
      </>
    );
  return (
    <>
      <p>Compare this key code with the one on the computer. Confirm there only if they match.</p>
      <code className="text-base font-semibold">{own}</code>
    </>
  );
}

export function HelperProgress({
  connection: c,
  wolf,
  demo,
  user,
  remove,
  oldKeyStuck,
  canType,
}: {
  canType: boolean;
  oldKeyStuck: boolean;
  connection: Connection;
  wolf: string;
  demo: string | null;
  user: string | undefined;
  remove: { disabled: boolean; busy: boolean; run: () => void };
}): ReactNode {
  const leaving = c.state === "disconnecting";
  const lost = orphaned(c);
  const removed = !leaving && !lost && c.state === "key_failed" && c.failure?.reason === "store_failed";
  const stuck = leaving && (c.failure?.reason === "revoke_failed" || lost);
  return (
    <>
      {leaving ? (
        <p role="status" className="text-sm">
          Disconnecting.{stuck ? "" : " It stays listed until the helper confirms."}{" "}
          {c.helperRefusal ? `${refusalOf(c.helperRefusal, lost ? "lost" : "leaving")} Revoke the key at the service.` : ""}
        </p>
      ) : null}
      {maybeHeld(c) ? <RemoveThere user={user} id={c.id} /> : null}
      {stuck ? (
        <div className="flex flex-col items-start gap-1.5 text-sm">
          <p>The console can't check whether the key was removed there.</p>
          <ConfirmButton
            label="I removed it there: take it off this list"
            confirmLabel="Confirm: I removed the key there"
            disabled={remove.disabled}
            busy={remove.busy}
            onConfirm={remove.run}
          />
        </div>
      ) : null}
      {helperUnreadable(c) ? (
        <p className="text-sm">The hub can't read its record of the helper, so the key and the tool settings can't be changed here.</p>
      ) : null}
      {!leaving && lost ? <p className="text-sm">To use it again, disconnect it and add it anew.</p> : null}
      {!leaving && c.helperRefusal ? (
        <Alert title={refusalTitle(c)}>
          <p className="[overflow-wrap:anywhere]">
            {refusalOf(c.helperRefusal, lost ? "lost" : undefined)} {canType ? askAgain(c) : ""}
          </p>
          {c.helperRefused === "rules" ? <p>{EARLIER_ACCESS}</p> : null}
          {!lost && earlierKeyInUse(c) ? <p>The earlier key is still in use.</p> : null}
        </Alert>
      ) : null}
      {removed ? <Alert title="The computer has no key for this connection">{canType ? <p>Type the key again to use this connection.</p> : null}</Alert> : null}
      {!leaving && !removed && !c.helperRefusal && c.failure ? (
        <Alert title="The key is not in use">{canType ? <p>Type the key again.</p> : null}</Alert>
      ) : null}
      {!leaving && c.movedFrom && oldKeyStuck ? (
        <Alert title={`${wolf} could not delete its old key`}>
          <p>Revoke it at the service.{lost ? "" : ` The move waits until ${wolf} has deleted it.`}</p>
        </Alert>
      ) : null}
      {!leaving && c.movedFrom && c.keyPending && !oldKeyStuck && !lost ? (
        <div role="status" className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
          <b>Waiting for {wolf} to delete its old key</b>
          <p>The computer gets the new key after that. If this takes long, check that {wolf} is running.</p>
        </div>
      ) : null}
      {!leaving && !c.movedFrom && c.waiting ? (
        <div role="status" className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
          <b>Waiting for confirmation on the computer</b>
          {c.keyPending || c.keyCode ? (
            <KeyCheck connection={c} wolf={wolf} demo={demo} />
          ) : (
            <p>An administrator confirms or rejects the change there. Until then it gives no access.</p>
          )}
        </div>
      ) : null}
      {!leaving && !lost && !c.movedFrom && !c.waiting && (c.keyPending || c.state === "waiting") ? (
        <p role="status" className="text-sm">
          Sent. Waiting for the helper to fetch the key.
        </p>
      ) : null}
    </>
  );
}

export function HelperProtection({ connection: c, helper, user }: { connection: Connection; helper: HelperTrust; user: string | undefined }): ReactNode {
  const reasons = c.protection?.reasons ?? [];
  const [shell, ...limits] = HELPER_LIMITS;
  const lost = orphaned(c);
  const clearable = c.readableByWolf && c.state === "connected" && !c.keyPending && !c.waiting && !c.movedFrom && !lost;
  return (
    <>
      <div className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
        {c.readableByWolf ? <b>{READABLE_LABEL}</b> : <Chip tone="warn">Not protected</Chip>}
        {!c.movedFrom && c.state === "connected" && !lost ? <p>{KEPT_OUTSIDE}</p> : null}
        {clearable ? (
          <>
            <p>
              To clear it, the key in use must be newly made and the old one revoked at the service. If it isn't, make a new key, type it here and confirm it on
              the computer first. Then, on the computer, log in as an administrator, become root, and run:
            </p>
            <code className="max-w-full rounded-md bg-accent px-2 py-1 text-xs [overflow-wrap:anywhere]">
              {REPLACED_COMMAND} {user ? visible(user) : "<linux user>"} {visible(c.id)}
            </code>
          </>
        ) : null}
        {!c.movedFrom && c.state === "connected" && !lost ? (
          <p>
            The key is kept by the locked helper{helper.state === "ok" ? `, for Linux user ${visible(helper.user)}` : ""}, not by {visible(c.wolf)}.
          </p>
        ) : null}
        <p>{PROMISE_WIDER}</p>
        <p>{PROMISE_ADMIN}</p>
        <p>{shell}</p>
        {reasons.length ? (
          <More title="Why it is not protected">
            {reasons.map((r) => (
              <p key={r}>{reasonText(r)}</p>
            ))}
          </More>
        ) : null}
        <More title="What the helper does not cover">
          {limits.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </More>
        {helper.state === "ok" ? (
          <More title="Helper fingerprint">
            <p>
              <Fingerprint value={helper.fingerprint} />
            </p>
          </More>
        ) : null}
      </div>
      <HelperChanged helper={helper} />
    </>
  );
}
