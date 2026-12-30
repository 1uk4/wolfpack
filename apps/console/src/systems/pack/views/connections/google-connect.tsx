"use client";
import { googleConnectionUrl, type GoogleChoice } from "@wolfpack/protocol";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRuntime } from "../../../../shared/app/app";
import { refusalText } from "../../../../shared/app/refusal";
import { Button } from "../../../../shared/ui/page";
import { useConnectionWrites, useGoogleClient, useConnectionsOnline } from "../../hooks";
import { useDemo } from "./demo";
import { GoogleSetup, type GoogleSetupProps } from "./google";
import { Alert, LinkButton } from "./parts";

export function CreateFailed({ title, error, retry, back }: { title: string; error: string; retry: () => void; back: ReactNode }): ReactNode {
  return (
    <Alert title={title} focus>
      <p className="[overflow-wrap:anywhere]">{error}</p>
      <p>Your Google project is saved, so you do not need to enter it again.</p>
      <span className="flex flex-wrap gap-2">
        <Button onClick={retry}>Try again</Button>
        {back}
      </span>
    </Alert>
  );
}

export function GoogleConnect({
  wolf,
  backHref,
  done,
  existing,
  at,
}: {
  wolf: string;
  backHref: string;
  done: (id: string) => void;
  existing?: { id: string; choice: GoogleChoice; cancel: () => void };
  at?: GoogleSetupProps["at"];
}): ReactNode {
  const { auth } = useRuntime();
  const hasHub = useSyncExternalStore(auth.subscribe, auth.get, auth.get).local !== true;
  const writes = useConnectionsOnline();
  const client = useGoogleClient(hasHub);
  const { create, startSignIn } = useConnectionWrites(wolf, useDemo());
  const [connecting, setConnecting] = useState(false);
  const [failed, setFailed] = useState<{ choice: GoogleChoice; error: string } | null>(null);

  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const connect = async (choice: GoogleChoice) => {
    setFailed(null);
    setConnecting(true);
    const id = existing?.id ?? `cn-${globalThis.crypto.randomUUID()}`;
    const changeId = `ch-${globalThis.crypto.randomUUID()}`;
    const r = existing
      ? await startSignIn.run({ id, body: { changeId } })
      : await create.run({ id, changeId, auth: "oauth", service: "google", name: "Google", url: googleConnectionUrl(choice) });
    if (!shown.current) return;
    setConnecting(false);
    if (r.ok) return done(id);
    setFailed({ choice, error: refusalText(r.error) });
  };

  if (connecting)
    return (
      <p role="status" className="text-sm">
        Connecting…
      </p>
    );
  if (failed)
    return (
      <CreateFailed
        title={existing ? "The sign-in was not started." : "Google was not connected."}
        error={failed.error}
        retry={() => void connect(failed.choice)}
        back={existing ? <Button onClick={existing.cancel}>Back</Button> : <LinkButton href={backHref}>Back</LinkButton>}
      />
    );
  return (
    <GoogleSetup
      wolf={wolf}
      client={client.load}
      onRetry={client.retry}
      hasHub={hasHub}
      writes={writes}
      save={client.save}
      onReady={(choice) => void connect(choice)}
      backHref={backHref}
      {...(existing ? { fixed: existing } : {})}
      {...(at ? { at } : {})}
    />
  );
}
