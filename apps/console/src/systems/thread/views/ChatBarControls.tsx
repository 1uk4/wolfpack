"use client";
// The floating bar's slot view ("chatbar.controls"): the thread's model tier and Auto-ship, over the same per-thread controller the page shares.
import { useEffect, useMemo, type ReactNode } from "react";
import { useComposerDeps, useThreadApi } from "../hooks";
import { useSharedThreadSession } from "../model/session";
import { sharedThreadSettings, type SettingsValues } from "../model/thread-settings";
import { ComposerControls } from "./ComposerControls";

function Bound({ api, threadId }: { api: NonNullable<ReturnType<typeof useThreadApi>>; threadId: string }): ReactNode {
	const deps = useComposerDeps();
	const { snapshot } = useSharedThreadSession(api, threadId);
	const server = (snapshot.thread as { settings?: SettingsValues } | null)?.settings;
	const settings = useMemo(
		() => sharedThreadSettings(threadId, server ?? { tier: "main", autoShip: false }, (patch) => deps.updateSettings(threadId, patch)),
		// One controller per thread: later server values come in through `adopt`.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[deps, threadId],
	);
	useEffect(() => {
		if (server) settings.adopt(server);
	}, [settings, server?.tier, server?.autoShip]); // eslint-disable-line react-hooks/exhaustive-deps
	return <ComposerControls settings={settings} {...(deps.models ? { models: deps.models } : {})} />;
}

export function ChatBarControls({ threadId }: { wolf: string; threadId: string }): ReactNode {
	const api = useThreadApi();
	return api ? <Bound api={api} threadId={threadId} /> : null;
}
