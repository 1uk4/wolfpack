// What a KB commit did, read from its file ops: the Recent changes rows show it as an icon.
export type ChangeKind = { kind: "new" | "removed" | "merged"; label: string };

export function changeKind(files: readonly { path?: string; op: string }[]): ChangeKind {
  if (files.some((f) => f.op === "delete")) return { kind: "removed", label: "Removed" };
  if (files.length > 0 && files.every((f) => f.op === "create")) return { kind: "new", label: "New entry" };
  return { kind: "merged", label: "Merged into an entry" };
}
