"use client";
// Send keys (work-wolfpack-qg1zv3l): create a send-only key for one wolf, see it once, see last use and waiting messages, switch it off.
import { Copy } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { formatTime } from "../../../shared/app/connection-banner";
import { loadOf, useNoticed, type Notice } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { Field, Input, Select } from "../../../shared/ui/form";
import { Button, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
import { useLocalKeys, useSendKeys, useSendKeyWrites, useWolves } from "../hooks";
import { demoScenario } from "../model/connections";
import { onlyThisComputer, sendAddress } from "../model/send-keys";

interface Made {
  label: string;
  wolf: string;
  key: string;
}

export function SendKeysSection(): ReactNode {
  const demo = demoScenario(useHashQuery());
  const local = useLocalKeys().data; // a pack started by `wolfpack up` has no hub, so nothing can receive a sent message
  return (
    <div data-testid="pack-send-keys" className="flex flex-col">
      <h3 className="mx-1 mb-1 text-sm font-semibold">Send keys</h3>
      <p className="mx-1 mb-3 text-xs text-muted-foreground">
        A send key lets something like an iPhone Shortcut put a message in one wolf&apos;s chat. It cannot read anything or do anything else.
      </p>
      {local && !demo ? <StateBlock kind="empty" text="Send keys need a hub. This computer runs without one." /> : <HubSendKeys demo={demo} />}
    </div>
  );
}

function HubSendKeys({ demo }: { demo: string | null }): ReactNode {
  const writes = useWritesEnabled();
  const q = useSendKeys(demo);
  const { create, revoke } = useSendKeyWrites(demo);
  const createNote = useNoticed(create);
  const revokeNote = useNoticed(revoke);
  // The secret lives here and nowhere else: closing or leaving the page forgets it.
  const [made, setMade] = useState<Made | null>(null);
  const busy = createNote.busy || revokeNote.busy;
  if (q.error?.status === 404) return <StateBlock kind="empty" text="Send keys need a newer hub. Update the hub from Pack, then come back." />;
  return (
    <QueryView load={loadOf(q)} loadingText="Loading send keys…" onRetry={q.refresh}>
      {(rows) => (
        <>
          {made ? (
            <NewKey made={made} onDone={() => setMade(null)} />
          ) : (
            <CreateForm
              disabled={!writes || busy}
              busy={createNote.busy}
              onCreate={(wolf, label) => createNote.run({ wolf, label, onKey: (key) => setMade({ wolf, label, key }) }, "Send key created.")}
            />
          )}
          <NoticeLine notice={revokeNote.notice ?? (createNote.notice?.ok ? null : createNote.notice)} />
          {rows.length === 0 ? (
            <StateBlock kind="empty" text="No send keys yet." />
          ) : (
            <>
              <p className="mx-1 mb-2 text-xs text-muted-foreground">
                A key works until you switch it off. Switching it off also deletes its waiting messages.
              </p>
              <SettingsGroup>
                <List label="Send keys">
                  {rows.map((k) => (
                    <Row
                      key={k.id}
                      keepText
                      title={<span className="whitespace-normal [overflow-wrap:anywhere]">{k.label}</span>}
                      detail={
                        <div className="[overflow-wrap:anywhere]">
                          <p>
                            {k.wolf} · Created {new Date(k.createdAt).toLocaleDateString()} ·{" "}
                            {k.lastUsedAt ? `Last used ${formatTime(k.lastUsedAt)}` : "Never used"}
                          </p>
                          {k.waiting > 0 ? (
                            <p className="text-foreground">
                              {k.waiting} {k.waiting === 1 ? "message" : "messages"} waiting, kept up to 24 hours
                            </p>
                          ) : null}
                        </div>
                      }
                    >
                      <ConfirmButton
                        label="Switch off"
                        confirmLabel={k.waiting > 0 ? `Confirm: switch off, delete ${k.waiting} waiting` : "Confirm: switch off"}
                        disabled={!writes || busy}
                        onConfirm={() => void revokeNote.run({ id: k.id }, `${k.label} switched off.`)}
                      />
                    </Row>
                  ))}
                </List>
              </SettingsGroup>
            </>
          )}
        </>
      )}
    </QueryView>
  );
}

function NoticeLine({ notice }: { notice: Notice | null }): ReactNode {
  if (!notice) return null;
  return (
    <p role={notice.ok ? "status" : "alert"} className={`mx-1 mb-2 text-sm ${notice.ok ? "text-foreground" : "text-destructive"}`}>
      {notice.text}
    </p>
  );
}

function CreateForm({ disabled, busy, onCreate }: { disabled: boolean; busy: boolean; onCreate: (wolf: string, label: string) => void }): ReactNode {
  const wolves = useWolves();
  const [picked, setPicked] = useState("");
  const [label, setLabel] = useState("");
  const names = (wolves.data?.wolves ?? []).filter((w) => !w.retired).map((w) => w.name);
  const only = names.length === 1 ? names[0]! : "";
  const wolf = names.includes(picked) ? picked : only;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!disabled && wolf && label.trim()) onCreate(wolf, label.trim());
  };
  if (wolves.error && !wolves.data) return <StateBlock kind="error" text="Couldn't load your wolves." onRetry={() => void wolves.refresh()} />;
  if (wolves.data && names.length === 0) return <StateBlock kind="empty" text="Add a wolf first: a send key belongs to one wolf." />;
  return (
    <form onSubmit={submit} className="mb-6 flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <Field label="Wolf">
        <Select value={wolf} onChange={(e) => setPicked(e.target.value)}>
          {only ? null : <option value="">Choose a wolf</option>}
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Key name" hint="So you can tell your keys apart, for example “My phone”.">
        <Input value={label} maxLength={64} autoComplete="off" onInput={(e) => setLabel(e.currentTarget.value)} />
      </Field>
      <div>
        <Button type="submit" busy={busy} disabled={disabled || !wolf || !label.trim()}>
          Create send key
        </Button>
      </div>
    </form>
  );
}

function CopyValue({ name, value, onFail }: { name: string; value: string; onFail: (failed: boolean) => void }): ReactNode {
  const copy = () => {
    onFail(false);
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(value))
      .catch(() => onFail(true));
  };
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{name}</p>
        <code className="block select-all break-all text-xs">{value}</code>
      </div>
      <Button label={`Copy ${name.toLowerCase()}`} title={`Copy ${name.toLowerCase()}`} onClick={copy}>
        <Copy aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

function NewKey({ made, onDone }: { made: Made; onDone: () => void }): ReactNode {
  const [copyFailed, setCopyFailed] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  // The form that had focus is gone, so a keyboard user starts from here.
  useEffect(() => title.current?.focus?.(), []);
  const value = (name: string, text: string) => <CopyValue name={name} value={text} onFail={setCopyFailed} />;
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-xl border border-border bg-card p-3 text-sm">
      <h4 ref={title} tabIndex={-1} className="font-medium [overflow-wrap:anywhere] outline-none">
        “{made.label}” can now send to {made.wolf}
      </h4>
      <p>Copy the key now. It will not be shown again.</p>
      {value("Key", made.key)}
      <p className="text-xs text-muted-foreground">In your sender, make a POST request with these. Your phone must be able to reach this hub.</p>
      {value("Address", sendAddress(window.location.origin, window.location.pathname))}
      {onlyThisComputer(window.location.origin) ? (
        <p className="text-xs text-muted-foreground">This address only works on this computer. For a phone, open Settings at the address your phone uses.</p>
      ) : null}
      {value("Authorization header", `Bearer ${made.key}`)}
      {value("JSON body", '{"id": "different-every-time", "text": "Your message"}')}
      <p className="text-xs text-muted-foreground">Give every message a different id, such as the current date and time.</p>
      {copyFailed ? (
        <p role="alert" className="text-xs text-destructive">
          Could not copy. Select the text and copy it by hand.
        </p>
      ) : null}
      <div>
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}
