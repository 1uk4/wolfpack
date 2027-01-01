"use client";
import { parseGoogleUrl, type ConnectionTool, type ToolRule } from "@wolfpack/protocol";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { SettingsGroup } from "../../../../shared/ui/settings-rows";
import { GOOGLE_NEVER_TOOLS, GOOGLE_TOOL_GROUPS, googleAsksAlways, googleLock, googleSummary } from "../../model/google";
import { PermissionsLink } from "./google-permissions";
import { HINT } from "./parts";
import { ToolItem } from "./tools";

export function GoogleSummary({ url }: { url: string }): ReactNode {
  const choice = parseGoogleUrl(url);
  return choice ? (
    <div className="text-sm">
      <p>{googleSummary(choice)}</p>
      <p className={HINT}>To change this access, disconnect Google and connect it again.</p>
    </div>
  ) : null;
}

export function GoogleTools({
  url,
  tools,
  disabled,
  save,
}: {
  url: string;
  tools: ConnectionTool[];
  disabled: boolean;
  save: (rules: ToolRule[], note?: string) => void;
}): ReactNode {
  const choice = parseGoogleUrl(url);
  if (!choice) return null;
  return (
    <div>
      {GOOGLE_TOOL_GROUPS.map((group) => (
        <SettingsGroup key={group.service} title={group.title}>
          {Object.entries<string>(group.tools).map(([name, label]) => {
            const tool = tools.find((t) => t.name === name);
            return tool ? (
              <ToolItem
                key={name}
                tool={tool}
                label={label}
                locked={googleLock(name, choice)}
                noAllow={googleAsksAlways(name)}
                disabled={disabled}
                save={save}
              />
            ) : null;
          })}
          {group.service === "gmail"
            ? GOOGLE_NEVER_TOOLS.map((label) => (
                <div key={label} className="flex min-h-11 flex-wrap items-center gap-x-3 border-t border-border px-3.5 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">{label}</span>
                  <span className={`inline-flex items-center gap-1 ${HINT}`}>
                    <Lock aria-hidden="true" className="size-3.5" />
                    Never possible with this connection
                  </span>
                </div>
              ))
            : null}
        </SettingsGroup>
      ))}
    </div>
  );
}

const Stays = (): ReactNode => (
  <>
    <p>Access at Google stays. You can remove it on Google's permissions page.</p>
    <PermissionsLink />
  </>
);

export function GoogleDisconnect({
  signedIn,
  shared,
  revokeAll,
  onRevokeAll,
}: {
  signedIn: boolean;
  shared: boolean;
  revokeAll: boolean;
  onRevokeAll: (on: boolean) => void;
}): ReactNode {
  if (!signedIn)
    return (
      <>
        <p>This wolf is not signed in to Google, so there is nothing to revoke.</p>
        <p>If you allowed access before, you can remove it on Google's permissions page.</p>
        <PermissionsLink />
      </>
    );
  return (
    <>
      <p>The wolf deletes its copy of the sign-in now, or when it returns.</p>
      {shared ? (
        <>
          <label className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-5" checked={revokeAll} onChange={(e) => onRevokeAll(e.target.checked)} />
            Also revoke (signs out your other wolves)
          </label>
          {revokeAll ? <p>The access is revoked at Google, and your other wolves are signed out.</p> : <Stays />}
        </>
      ) : (
        <p>The access is revoked at Google.</p>
      )}
    </>
  );
}

export function GoogleSignOut({ shared }: { shared: boolean }): ReactNode {
  return <p>{shared ? "Access at Google stays, because your other wolves use it." : "The access is revoked at Google."}</p>;
}
