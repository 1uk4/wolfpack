/** Dev-only aid for checking the docked composer: localStorage "wolfpack.dev.askDemo" = 1 adds a sample questionnaire (a free-text question and one with an Other box) to the attached thread. Saves and Submit go to the real hub and fail there. Inert in production builds. */
import type { PendingCard } from "@wolfpack/protocol";

const cache = new Map<string, PendingCard[]>();

export function askDemoPending(threadId: string): PendingCard[] {
	if (process.env.NODE_ENV === "production") return [];
	try {
		if (globalThis.localStorage?.getItem("wolfpack.dev.askDemo") !== "1") return [];
	} catch {
		return [];
	}
	let hit = cache.get(threadId);
	if (!hit) {
		hit = [{
			callId: "demo-ask", threadId, raisedAt: "2026-12-11T09:00:00.000Z",
			card: {
				tool: "ask", paged: true, title: "Sample questions",
				fields: [
					{ id: "name", kind: "free-text", label: "What should we call the release?" },
					{ id: "env", kind: "single", label: "Where should it ship first?", options: [{ value: "stage", label: "Staging" }, { value: "prod", label: "Production" }] },
				],
				steps: [{ fields: ["name", "env"] }],
			},
		} as unknown as PendingCard];
		cache.set(threadId, hit);
	}
	return hit;
}
