"use client";
// Thread's hooks: what /threads calls to get its adapter and the composer's ports.
import { useMemo } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { ThreadApi } from "./api";
import { createBrowserEnv } from "./model/dictation";
import { createWarmMinter } from "./model/warm-minter";
import { draftPortFor, mintSttToken, mutations, queries, settingsWriterFor, threadApiFor, type BindCardTextInput, type SaveCardPageInput } from "./service";
import type { ComposerDeps } from "./views/ThreadPage";

/** The adapter for the thread source the hub pref names; null until the pref is read. */
export function useThreadApi(): ThreadApi | null {
	const rt = useRuntime();
	const source = useServiceQuery(queries.source(rt.client.prefs)).data ?? null;
	return useMemo(() => (source === null ? null : threadApiFor(source, rt.client.api)), [rt, source]);
}

type CardData = Awaited<ReturnType<ReturnType<typeof queries.card>["queryFn"]>>;
type Body<K extends keyof typeof mutations> = Parameters<ReturnType<(typeof mutations)[K]>["mutationFn"]>[0];

/** One paged ask's session on the wolf (page reached, saved answers, drafts, note), kept fresh by the thread's card events. */
export function useCard(threadId: string, cardId: string): QueryShape<CardData> {
	return useServiceQuery(queries.card(useRuntime().client.api, threadId, cardId));
}

/** Saves one page as a draft (Next / Back): `run({page, body})`. */
export function useSaveCardPage(threadId: string, cardId: string): MutationShape<SaveCardPageInput, unknown> {
	return useServiceMutation(mutations.savePage(useRuntime().client.api, threadId, cardId));
}

/** Stores the note typed beside the questionnaire (empty clears it): `run({text?, attachments?})`. */
export function useCardNote(threadId: string, cardId: string): MutationShape<Body<"note">, unknown> {
	return useServiceMutation(mutations.note(useRuntime().client.api, threadId, cardId));
}

/** Submits the card once; also refreshes the thread detail: `run({answers?, note?, stepsKey?})`. */
export function useSubmitCard(threadId: string, cardId: string): MutationShape<Body<"submit">, unknown> {
	return useServiceMutation(mutations.submit(useRuntime().client.api, threadId, cardId));
}

/** Holds typed text or images as one question's free-text answer: `run({qid, body})`. */
export function useBindCardText(threadId: string, cardId: string): MutationShape<BindCardTextInput, unknown> {
	return useServiceMutation(mutations.bindText(useRuntime().client.api, threadId, cardId));
}

/** The composer's ports: the draft store, the settings write and the dictation environment. */
export function useComposerDeps(): ComposerDeps {
	const rt = useRuntime();
	return useMemo<ComposerDeps>(() => {
		const write = settingsWriterFor(rt.client.api);
		return {
			draftPort: draftPortFor(rt.client.prefs),
			updateSettings: (id, patch) => write(id, patch),
			dictationEnv: createBrowserEnv((() => {
				const mintToken = () => mintSttToken(rt.client.api);
				const warm = createWarmMinter(mintToken);
				return { mint: warm.mint, mintFresh: () => createWarmMinter(mintToken).mint(), refresh: warm.refresh };
			})()),
		};
	}, [rt]);
}
