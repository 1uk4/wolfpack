"use client";
import type { ReactNode } from "react";
import { parseHash } from "../../../shared/shell/hash-router";
import { useHashPath, useHashQuery } from "../../../shared/shell/route-seam";
import type { ThreadApi } from "../api";
import { useThreadApi } from "../hooks";
import { ThreadList } from "./ThreadList";
import { ThreadPage } from "./ThreadPage";

/** `#/threads` is the list; `#/threads?id=<thread>` is one thread (`?wolf=<name>` narrows the list). Pure given the api. */
export function ThreadsRoute({ api, hash }: { api: ThreadApi; hash: string }): ReactNode {
	const { query } = parseHash(hash);
	const id = query.get("id");
	if (id) return <ThreadPage api={api} id={id} hash={hash} />;
	return <ThreadList api={api} {...(query.get("wolf") ? { wolf: query.get("wolf")! } : {})} />;
}

/** The /threads page: the adapter for the hub's thread source, from the thread hooks. */
export function ThreadsPage(): ReactNode {
	const path = useHashPath();
	const q = useHashQuery().toString();
	const hash = `#${path}${q ? `?${q}` : ""}`;
	const api = useThreadApi();
	if (!api) return <p className="p-4 text-sm text-neutral-500">Loading.</p>;
	return <ThreadsRoute api={api} hash={hash} />;
}
