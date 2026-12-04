// The one QueryClient of the console (decision 0105). Created once per runtime and handed to views through <DataProvider>; services and hooks
// take everything as parameters and keep no state of their own.
import { QueryClient, type QueryClientConfig } from "@tanstack/react-query";

export const STALE_MS = 30_000;
const MAX_RETRIES = 2;

/** The status of a refusal, when the error carries one (V1ClientError.status). */
const statusOf = (e: unknown): number | undefined => {
	const s = (e as { status?: unknown } | null)?.status;
	return typeof s === "number" ? s : undefined;
};

/** Retry twice, except on a 4xx: a refusal (401, 403, 404, 412 ...) will not change by asking again. */
export function retryUnlessRefused(failures: number, error: unknown): boolean {
	const st = statusOf(error);
	if (st !== undefined && st >= 400 && st < 500) return false;
	return failures < MAX_RETRIES;
}

export function createQueryClient(overrides: QueryClientConfig["defaultOptions"] = {}): QueryClient {
	return new QueryClient({
		defaultOptions: {
			...overrides,
			queries: {
				staleTime: STALE_MS,
				retry: retryUnlessRefused,
				retryDelay: (n) => Math.min(1000 * 2 ** n, 4000),
				// Offline reading comes from the persisted cache; a refetch on focus would only churn the hub.
				refetchOnWindowFocus: false,
				...overrides.queries,
			},
			mutations: { retry: false, ...overrides.mutations },
		},
	});
}
