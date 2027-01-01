import { chmodSync, chownSync, lstatSync, readFileSync, type Stats } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_PATHS = {
  config: "/etc/wolfpack-helper/config.json",
  state: "/var/lib/wolfpack-helper",
  run: "/run/wolfpack-helper",
  groups: "/etc/group",
};

export function groupId(name: string, groupFile: string): number {
  const row = readFileSync(groupFile, "utf8")
    .split("\n")
    .map((line) => line.split(":"))
    .find((fields) => fields[0] === name);
  const gid = /^\d+$/.test(row?.[2] ?? "") ? Number(row![2]) : 0;
  if (gid === 0) throw new Error(`group ${name} is missing`);
  return gid;
}

export function giveToGroup(path: string, gid: number, mode: number): void {
  chownSync(path, -1, gid);
  chmodSync(path, mode);
}

export function isPrivate(path: string, kind: "file" | "dir"): boolean {
  const s = lstatSync(path);
  return (kind === "file" ? s.isFile() : s.isDirectory()) && s.uid === process.getuid?.() && (s.mode & 0o077) === 0;
}

export function isOwnedReadOnly(path: string, owner: number): boolean {
  const file = lstatSync(path);
  const folder = lstatSync(dirname(path));
  const closed = (s: Stats) => s.uid === owner && (s.mode & 0o022) === 0;
  return file.isFile() && folder.isDirectory() && closed(file) && closed(folder);
}
