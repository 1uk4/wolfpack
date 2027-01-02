"use client";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
// The Pack Devices section (work-wolfpack-6HekjhV, PK-08.6): the paired devices with Revoke, and pairing with a QR of the link.
import { Copy, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { useDevices, useLocalKeys, useMintPairingCode, useRevokeDevice } from "../hooks";
import { pairingLink } from "../model";
import { QrCode } from "./qr";

function Notice({ notice }: { notice: { ok: boolean; text: string } | null }): ReactNode {
  if (!notice) return null;
  return (
    <p role={notice.ok ? "status" : "alert"} className={`px-4 pt-2 text-sm ${notice.ok ? "text-foreground" : "text-destructive"}`}>
      {notice.text}
    </p>
  );
}

export function DevicesSection(): ReactNode {
  const local = useLocalKeys().data; // a pack started by `wolfpack up` has no hub and no pairing: this computer is the only device
  if (local) return <LocalDevice />;
  return <HubDevices />;
}

function LocalDevice(): ReactNode {
  return (
    <div data-testid="pack-devices" className="flex flex-col">
      <SettingsGroup>
        <List label="Devices">
          <Row title="This computer" detail="No hub: nothing else is paired." />
        </List>
      </SettingsGroup>
    </div>
  );
}

function HubDevices(): ReactNode {
  const writes = useWritesEnabled();
  const q = useDevices();
  const mintNote = useNoticed(useMintPairingCode());
  const revoke = useNoticed(useRevokeDevice());
  const busy = mintNote.busy || revoke.busy;
  const [minted, setMinted] = useState<{ link: string; expiresAt: string } | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const mint = () =>
    void mintNote.run({}, "Pairing code made. It works once.", (r) => setMinted({ link: pairingLink(window.location.origin, r.code), expiresAt: r.expiresAt }));
  const copy = (text: string) => {
    setCopyFailed(false);
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .catch(() => setCopyFailed(true));
  };
  return (
    <div data-testid="pack-devices" className="flex flex-col">
      <p className="mx-1 mb-2 text-xs text-muted-foreground">
        Every paired browser and phone can read, chat with your wolves and edit work. Only devices marked as yours can change wolf settings and model keys,
        graduate work and decide approval requests. Revoke any you don&apos;t recognise.
      </p>
      <div className="mb-4">
        <Button disabled={!writes || busy} onClick={mint}>
          <Plus aria-hidden="true" className="size-4" /> Pair a new device
        </Button>
      </div>
      <Notice notice={revoke.notice ?? mintNote.notice} />
      {minted ? (
        <div className="mb-4 flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
          <p>Open this link on the new device (expires {new Date(minted.expiresAt).toLocaleTimeString()}):</p>
          <QrCode text={minted.link} />
          <code className="break-all text-xs">{minted.link}</code>
          <div>
            <Button onClick={() => copy(minted.link)}>
              <Copy aria-hidden="true" className="size-4" /> Copy link
            </Button>
          </div>
          {copyFailed ? (
            <p role="alert" className="text-xs text-destructive">
              Could not copy. Select the link and copy it by hand.
            </p>
          ) : null}
        </div>
      ) : null}
      <QueryView load={loadOf(q)} loadingText="Loading devices…" onRetry={q.refresh}>
        {(all) => {
          const devices = all;
          if (devices.length === 0) return <StateBlock kind="empty" text={"No paired devices."} />;
          return (
            <SettingsGroup>
              <List label="Devices">
                {devices.map((d) => (
                  <Row
                    key={d.id}
                    title={d.label || d.id}
                    status={d.self ? <Chip tone="ok">this device</Chip> : undefined}
                    detail={`${d.kind} · ${d.lastUsedAt ? `last used ${new Date(d.lastUsedAt).toLocaleString()}` : "never used"} · id ${d.id}`}
                  >
                    <ConfirmButton label="Revoke" disabled={!writes || busy} onConfirm={() => revoke.run({ id: d.id }, `${d.label || d.id} revoked.`)} />
                  </Row>
                ))}
              </List>
            </SettingsGroup>
          );
        }}
      </QueryView>
    </div>
  );
}
