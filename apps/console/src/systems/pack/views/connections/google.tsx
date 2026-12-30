"use client";
import { PutGoogleClientBodySchema, type GoogleClientStatus, type PutGoogleClientBody } from "@wolfpack/protocol";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Load } from "../../../../shared/query/hooks";
import { QueryView } from "../../../../shared/query/query-view";
import { Button, Chip } from "../../../../shared/ui/page";
import { SettingsGroup } from "../../../../shared/ui/settings-rows";
import { CALENDAR_OPTIONS, canContinue, GMAIL_OPTIONS, GOOGLE_APIS, GOOGLE_SETUP_URL, type GoogleChoice } from "../../model/google";
import { Alert, HINT, INPUT, LinkButton, PRIMARY } from "./parts";

const SECONDARY = "inline-flex min-h-11 items-center justify-center rounded-md border border-border px-3 text-sm";

export interface GoogleSetupProps {
  wolf: string;
  client: Load<GoogleClientStatus>;
  onRetry: () => void;
  hasHub: boolean;
  writes: boolean;
  save: (body: PutGoogleClientBody) => Promise<{ ok: true } | { ok: false; error: { code?: string } }>;
  onReady: (choice: GoogleChoice) => void;
  backHref: string;
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }): ReactNode {
  return (
    <>
      <p className={HINT}>Step {n} of 4</p>
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </>
  );
}

function SignInNotProtected({ wolf }: { wolf: string }): ReactNode {
  return (
    <div className="flex flex-col items-start gap-1.5 rounded-xl border border-border px-3.5 py-3 text-sm">
      <Chip tone="warn">Not protected</Chip>
      <p>
        <span className="sr-only">Not protected. </span>
        {wolf}'s shell can reach this Google sign-in. So can other wolves on this computer that run as the same user.
      </p>
    </div>
  );
}

function Options<V extends string>({
  legend,
  note,
  options,
  value,
  onChange,
}: {
  legend: string;
  note?: string;
  options: readonly { value: V; label: string; detail: string }[];
  value: V;
  onChange: (v: V) => void;
}): ReactNode {
  const name = useId();
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-sm font-semibold">{legend}</legend>
      {note ? <p className={HINT}>{note}</p> : null}
      <SettingsGroup>
        {options.map((o) => (
          <label
            key={o.value}
            className="grid min-h-11 cursor-pointer grid-cols-[auto_1fr] items-center gap-x-3 border-t border-border px-3.5 py-2 text-sm first:border-t-0"
          >
            <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} className="row-span-2" />
            <b className="font-normal">{o.label}</b>
            <span className={HINT}>{o.detail}</span>
          </label>
        ))}
      </SettingsGroup>
    </fieldset>
  );
}

function External({ href, children, className }: { href: string; children: ReactNode; className: string }): ReactNode {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}

const PICKS = ["Create a new project", "App type: Desktop app", "Tick Use this client for an AI-powered agent", "Tick I agree", "Continue"];

function Project({ choice, back, next }: { choice: GoogleChoice; back: () => void; next: () => void }): ReactNode {
  return (
    <Step n={2} title="Make your Google project">
      <p className="text-sm">You do this once. Your other wolves reuse it.</p>
      <div>
        <External href={GOOGLE_SETUP_URL} className={PRIMARY}>
          Open Google ↗
        </External>
      </div>
      <p className="text-sm font-medium">What to pick on Google's page</p>
      <ol className="list-decimal rounded-xl border border-border py-3 pr-3.5 pl-8 text-sm">
        {PICKS.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ol>
      <p className="text-sm">Google then shows a Client ID and a Client Secret. Keep that page open: it may not show the secret again.</p>
      <p className="text-sm">Now turn these on in the same project. Open each one, check the project at the top, and choose Enable.</p>
      <div className="flex flex-wrap gap-2">
        {GOOGLE_APIS.filter((a) => choice[a.service] !== "off").map((a) => (
          <External key={a.service} href={a.url} className={SECONDARY}>
            {a.name} ↗
          </External>
        ))}
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" onClick={back} className={SECONDARY}>
          Back
        </button>
        <button type="button" onClick={next} className={PRIMARY}>
          I have them
        </button>
      </div>
    </Step>
  );
}

const OFFLINE = "The console can't reach the hub, so nothing can be saved right now.";

function saveError(code: string | undefined): string {
  if (code === "forbidden") return "Only the owner can save this. The hub refused it.";
  return "The Client ID and Secret were not saved. Check the connection, enter the secret again and retry.";
}

function paste(input: HTMLInputElement | null, done: () => void, fail: () => void): void {
  void navigator.clipboard.readText().then((v) => {
    if (!input) return;
    input.value = v.trim();
    done();
  }, fail);
}

function ClientForm({ writes, save, saved, back }: { writes: boolean; save: GoogleSetupProps["save"]; saved: () => void; back: () => void }): ReactNode {
  const id = useId();
  const clientId = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = () => setFilled(!!clientId.current?.value.trim() && !!secret.current?.value.trim());

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!clientId.current || !secret.current || !filled || !writes || sending.current) return;
    const body = PutGoogleClientBodySchema.safeParse({ clientId: clientId.current.value.trim(), clientSecret: secret.current.value.trim() });
    secret.current.value = "";
    setFilled(false);
    if (!body.success)
      return setError(
        body.error.issues[0]?.path[0] === "clientId"
          ? "That is not a Client ID. It ends in .apps.googleusercontent.com."
          : "That is not a Client Secret. Copy it again from Google.",
      );
    setError(null);
    setBusy(true);
    sending.current = true;
    const r = await save(body.data).catch(() => ({ ok: false as const, error: { code: undefined } }));
    sending.current = false;
    setBusy(false);
    if (r.ok) return saved();
    setError(saveError(r.error.code));
  };

  const field = (name: string, ref: typeof clientId, type: "text" | "password") => (
    <>
      <label className="text-sm font-medium" htmlFor={`${id}-${type}`}>
        {name}
      </label>
      <div className="flex gap-2">
        <input
          id={`${id}-${type}`}
          ref={ref}
          type={type}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={`Paste the ${name}`}
          className={INPUT}
          onInput={check}
        />
        {typeof navigator !== "undefined" && navigator.clipboard && "readText" in navigator.clipboard ? (
          <Button
            label={`Paste ${name}`}
            onClick={() => paste(ref.current, check, () => setError("The browser did not allow reading the clipboard. Paste into the field instead."))}
          >
            Paste
          </Button>
        ) : null}
      </div>
    </>
  );

  return (
    <Step n={3} title="Copy two things from Google">
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        {field("Client ID", clientId, "text")}
        {field("Client Secret", secret, "password")}
        <p className={HINT}>The Client Secret is hidden and will not be shown again.</p>
        {writes ? null : (
          <p role="status" className="text-sm">
            {OFFLINE}
          </p>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" onClick={back} disabled={busy} className={SECONDARY}>
            Back
          </button>
          <button type="button" onClick={() => void submit()} disabled={!filled || busy || !writes} aria-busy={busy || undefined} className={PRIMARY}>
            {busy ? "Saving…" : "Continue"}
          </button>
        </div>
      </form>
    </Step>
  );
}

function Steps({ wolf, status, writes, save, onReady, backHref }: GoogleSetupProps & { status: GoogleClientStatus }): ReactNode {
  const [choice, setChoice] = useState<GoogleChoice>({ gmail: "read", calendar: "read" });
  const valid = canContinue(choice);
  const [step, setStep] = useState<"choose" | "project" | "client">("choose");
  const [replacing, setReplacing] = useState(false);
  const skip = status.set && !replacing;
  const warning = replacing ? (
    <Alert title="This replaces the saved Google project">
      <p>Saving a new Client ID and Secret replaces the saved project for wolves that sign in later.</p>
    </Alert>
  ) : null;

  if (step === "project")
    return (
      <>
        {warning}
        <Project choice={choice} back={() => setStep("choose")} next={() => setStep("client")} />
      </>
    );
  if (step === "client")
    return (
      <>
        {warning}
        <SignInNotProtected wolf={wolf} />
        <ClientForm writes={writes} save={save} saved={() => onReady(choice)} back={() => setStep("project")} />
      </>
    );
  return (
    <Step n={1} title={`What may ${wolf} do?`}>
      <Options
        legend="Gmail"
        note={`Sending is always off: ${wolf} can never send email. It also can't change a draft that has formatting or attachments. It creates a new draft instead.`}
        options={GMAIL_OPTIONS}
        value={choice.gmail}
        onChange={(gmail) => setChoice({ ...choice, gmail })}
      />
      <Options legend="Calendar" options={CALENDAR_OPTIONS} value={choice.calendar} onChange={(calendar) => setChoice({ ...choice, calendar })} />
      {valid ? null : (
        <p role="alert" className="text-sm text-destructive">
          Turn on Gmail or Calendar to continue.
        </p>
      )}
      <SignInNotProtected wolf={wolf} />
      {writes ? null : (
        <p role="status" className="text-sm">
          {OFFLINE}
        </p>
      )}
      {status.set ? (
        <>
          <p className={HINT}>{replacing ? "You will set up another project." : "Your Google project is saved, so you go straight to signing in."}</p>
          <div>
            <button type="button" onClick={() => setReplacing(!replacing)} className={SECONDARY}>
              {replacing ? "Keep the saved project" : "Use a different project"}
            </button>
          </div>
          {warning}
        </>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <LinkButton href={backHref}>Back</LinkButton>
        <button type="button" onClick={() => (skip ? onReady(choice) : setStep("project"))} disabled={!valid || !writes} className={PRIMARY}>
          Continue
        </button>
      </div>
    </Step>
  );
}

export function GoogleSetup(props: GoogleSetupProps): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {props.hasHub ? (
        <QueryView load={props.client} loadingText="Loading Google setup…" onRetry={props.onRetry}>
          {(status) => <Steps {...props} status={status} />}
        </QueryView>
      ) : (
        <>
          <Alert title="Google needs a Wolfpack hub">
            <p>Your Google project's ID and secret are kept on the hub, and there is none here. Set one up before you make anything at Google.</p>
          </Alert>
          <div>
            <LinkButton href={props.backHref}>Back</LinkButton>
          </div>
        </>
      )}
    </div>
  );
}
