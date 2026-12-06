import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { createSlotProxy } from "./runtime-preview-slot-proxy.mjs";

const open: http.Server[] = [];
const listen = async (s: http.Server) => {
	await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
	open.push(s);
	return (s.address() as AddressInfo).port;
};
afterEach(() => open.splice(0).forEach((s) => s.close()));

describe("static-shell slot proxy", () => {
	it("serves the UI from next dev and sends /v1 to the hub with the slot token unless the browser has its own", async () => {
		const ui = await listen(http.createServer((_q, r) => r.end("UI")));
		const hub = await listen(http.createServer((q, r) => r.end(`hub ${q.url} auth=${q.headers.authorization ?? "none"}`)));
		const front = await listen(createSlotProxy({ ui: { host: "127.0.0.1", port: ui }, hub: { url: `http://127.0.0.1:${hub}`, token: "T1" } }));
		const get = (p: string, h: Record<string, string> = {}) => fetch(`http://127.0.0.1:${front}${p}`, { headers: h }).then((r) => r.text());
		expect(await get("/")).toBe("UI");
		expect(await get("/v1/health")).toBe("hub /v1/health auth=Bearer T1");
		expect(await get("/v1/health", { authorization: "Bearer own" })).toBe("hub /v1/health auth=Bearer own");
		expect(await get("/v1x")).toBe("UI");
	});
});
