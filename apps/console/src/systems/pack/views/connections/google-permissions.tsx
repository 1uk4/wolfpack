"use client";
import type { Permissions } from "@wolfpack/protocol";
import type { ReactNode } from "react";
import { GOOGLE_PERMISSIONS_URL, permissionDifference } from "../../model/google";
import { visible } from "../../model/helper";

const TICK_ALL = "Sign in again and leave every box ticked.";

export function PermissionsLink(): ReactNode {
  return (
    <a href={GOOGLE_PERMISSIONS_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">
      Google's permissions page ↗
    </a>
  );
}

const Names = ({ label, names }: { label: string; names: string[] }): ReactNode => (
  <p className="[overflow-wrap:anywhere]">
    <bdi>
      {label}: {visible(names.join(", "))}
    </bdi>
  </p>
);

export function PermissionsDiff({ permissions }: { permissions: Permissions }): ReactNode {
  const difference = permissionDifference(permissions);
  if (!difference)
    return (
      <>
        <p>Google did not list what it granted.</p>
        <p>{TICK_ALL}</p>
      </>
    );
  const { missing, extra } = difference;
  return (
    <>
      {missing.length ? (
        <>
          <Names label="Not granted" names={missing} />
          <p>{TICK_ALL}</p>
        </>
      ) : null}
      {extra.length ? (
        <>
          <Names label="Granted but not asked for" names={extra} />
          <p>Remove this project's access, then sign in again.</p>
          <p>Removing the access there also signs out this wolf and other wolves that use the same Google project.</p>
          <PermissionsLink />
        </>
      ) : null}
    </>
  );
}
