// A cached speech-to-text token, so a dictation start does not wait on a mint. Pure given its mint function and clock.

/** A token lives 3 minutes before it is minted again. */
export const WARM_TOKEN_TTL_MS = 3 * 60_000;

export type MintResult = { state: "ok"; token: string } | { state: "not_configured" };

export interface WarmMinter {
	/** The cached token, or one in-flight mint. A failed mint rejects and leaves nothing cached. */
	mint(): Promise<MintResult>;
	/** Mints in the background for the next run. Never throws. */
	refresh(): void;
}

const isNotConfigured = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { code?: unknown }).code === "not_configured";

export function createWarmMinter(mint: () => Promise<string>, now: () => number = Date.now, ttlMs: number = WARM_TOKEN_TTL_MS): WarmMinter {
	let cached: { promise: Promise<MintResult>; at: number } | null = null;
	const start = (): Promise<MintResult> => {
		const entry = {
			at: now(),
			promise: mint().then(
				(token): MintResult => ({ state: "ok", token }),
				(e: unknown): MintResult => {
					if (cached === entry) cached = null;
					if (isNotConfigured(e)) return { state: "not_configured" };
					throw e;
				},
			),
		};
		cached = entry;
		// A missing key is not worth keeping: the owner may add one next.
		void entry.promise.then((r) => { if (r.state === "not_configured" && cached === entry) cached = null; }, () => {});
		return entry.promise;
	};
	return {
		mint: () => (cached && now() - cached.at <= ttlMs ? cached.promise : start()),
		refresh: () => { start().catch(() => {}); },
	};
}
