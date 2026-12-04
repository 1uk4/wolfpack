// The shared data layer's own behaviour (decision 0105): what the device cache keeps and drops, and which failures are retried.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client";
import { QueryClient } from "@tanstack/react-query";

const { retryUnlessRefused, createQueryClient } = await import("../../src/shared/data/query-client.ts");
const { startPersist, memoryKeyValue } = await import("../../src/shared/data/persist.ts");

describe("query client", () => {
	it("retries twice, and never retries a refusal (4xx)", () => {
		const unavailable = new V1ClientError("unavailable", "down", undefined, undefined, 503);
		const forbidden = new V1ClientError("forbidden", "no", undefined, undefined, 403);
		assert.equal(retryUnlessRefused(0, unavailable), true);
		assert.equal(retryUnlessRefused(1, unavailable), true);
		assert.equal(retryUnlessRefused(2, unavailable), false);
		assert.equal(retryUnlessRefused(0, forbidden), false);
		assert.equal(createQueryClient().getDefaultOptions().queries?.staleTime, 30_000);
	});
});

describe("device cache", () => {
	/** A client holding a list answer: persisted only when its query says `meta.persist`. */
	async function stored(hubOrigin: string, kv = memoryKeyValue()) {
		const client = new QueryClient();
		const p = startPersist(client, { hubOrigin, storage: kv });
		await p.ready;
		await client.fetchQuery({ queryKey: ["work", "list", "alpha"], queryFn: async () => ["kept"], meta: { persist: true } });
		await client.fetchQuery({ queryKey: ["work", "item", "x"], queryFn: async () => "private body" });
		await new Promise((r) => setTimeout(r, 1200));
		p.stop();
		client.clear();
		return kv;
	}
	async function restoreInto(hubOrigin: string, kv: Awaited<ReturnType<typeof stored>>): Promise<QueryClient> {
		const client = new QueryClient();
		await startPersist(client, { hubOrigin, storage: kv }).ready;
		return client;
	}

	it("restores a persisted answer on the same hub and protocol, and never stores an answer that did not opt in", async () => {
		const kv = await stored("hub|https://a.example");
		const back = await restoreInto("hub|https://a.example", kv);
		assert.deepEqual(back.getQueryData(["work", "list", "alpha"]), ["kept"]);
		assert.equal(back.getQueryData(["work", "item", "x"]), undefined);
	});

	it("drops the stored cache when the hub is another one (the buster differs)", async () => {
		const kv = await stored("hub|https://a.example");
		const other = await restoreInto("hub|https://b.example", kv);
		assert.equal(other.getQueryData(["work", "list", "alpha"]), undefined);
	});
});
