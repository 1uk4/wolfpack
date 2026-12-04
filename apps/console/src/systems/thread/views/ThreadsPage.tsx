"use client";
import type { ReactNode } from "react";
import { parseHash } from "../../../shared/shell/hash-router";
import { useHashPath, useHashQuery } from "../../../shared/shell/route-seam";
import type { ThreadApi } from "../api";
import { useComposerDeps, useThreadApi } from "../hooks";
import { ThreadList } from "./ThreadList";
import { ThreadPage, type ComposerDeps } from "./ThreadPage";

/** `#/threads` is the list; `#/threads?id=<thread>` is one thread (`?wolf=<name>` narrows the list). Pure given the api. */
export function ThreadsRoute({ api, hash, composer }: { api: ThreadApi; hash: string; composer?: ComposerDeps }): ReactNode {
	const { query } = parseHash(hash);
	const id = query.get("id");
	if (id) return <ThreadPage api={api} id={id} hash={hash} {...(composer ? { composer } : {})} />;
	return <ThreadList api={api} {...(query.get("wolf") ? { wolf: query.get("wolf")! } : {})} />;
}

/** The /threads page: the adapter for the hub's thread source, and the composer's ports, from the thread hooks. */
export function ThreadsPage(): ReactNode {
	const path = useHashPath();
	const q = useHashQuery().toString();
	const hash = `#${path}${q ? `?${q}` : ""}`;
	const api = useThreadApi();
	const composer = useComposerDeps();
	if (!api) return <p className="p-4 text-sm text-neutral-500">Loading.</p>;
	return <ThreadsRoute api={api} hash={hash} composer={composer} />;
}
