// placeholder: replaced by work-wolfpack-KHaYt9J
import type { ReactElement } from "react";

/** `@wolfpack/protocol` does not export BranchNode (the tree is a loose record on the wire); the real component defines the type. */
export type BranchNode = Record<string, unknown>;

export function WorkspaceScope(_props: {
	tree: BranchNode;
	root: string;
	fetchFile: (relPath: string) => Promise<{ path: string; size: number; binary: boolean; truncated: boolean; content?: string }>;
	onPin?: (p: { path: string; startLine: number; endLine: number }) => void;
}): ReactElement {
	throw new Error("WorkspaceScope placeholder");
}
