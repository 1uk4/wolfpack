import { createConnectionStore, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { generateMachineKeyPair, keyFingerprint, unseal } from "@wolfpack/protocol";

const { PackPage } = await import("../../src/systems/pack/views/index.tsx");

afterEach(unmountView);

const SECRET = "sk-ant-SECRET-VALUE-123";
const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;
const click = (el: Element) => act(async () => { el.dispatchEvent(new (Ev())("click", { bubbles: true })); await tick(); });
const btn = (host: Element, re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "") || re.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement;
/** The key field is uncontrolled (read once on save), so typing is setting its value. */
/** The sealing probe answers a moment after mount; the Set buttons stay disabled until it has. */
/** Save key is a submit button: a browser turns its click into the form's submit event, which is what is sent here. */
const submit = (host: Element) => act(async () => { host.querySelector("form")!.dispatchEvent(new (Ev())("submit", { bubbles: true, cancelable: true })); await tick(); });
const settle = () => act(async () => { await tick(60); });
const type = (el: HTMLInputElement, value: string) => { el.value = value; };

async function fakeApi(over: { changed?: boolean; noKey?: boolean; commandOk?: boolean } = {}) {
	const pair = await generateMachineKeyPair();
	const calls = { ack: [] as { path: { id: string }; body: { fingerprint: string } }[], command: [] as { path: { id: string }; body: { kind: string; args?: { slot: string }; sealed?: string; id?: string } }[] };
	const api = {
		machines: {
			list: async () => ({ revision: 1, etag: "e.1", machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker"] }] }),
			keys: async () => ({
				keys: [{ name: "anthropic", set: false }],
				...(over.noKey ? {} : { machineKey: { publicKey: pair.publicKey, fingerprint: await keyFingerprint(pair.publicKey), changed: over.changed === true } }),
			}),
			command: async (a: (typeof calls.command)[number]) => { calls.command.push(a); return { id: a.body.id ?? "c", ok: over.commandOk !== false, ...(over.commandOk === false ? { code: "timeout" } : {}) }; },
			ackKey: async (a: (typeof calls.ack)[number]) => { calls.ack.push(a); return { ok: true }; },
		},
		presence: { get: async () => ({ machines: [{ id: "acme", machine: "acme", link: "online", at: 1, ageS: 4, versions: {}, entries: [] }], wolves: [], consoles: [], hub: {} }) },
	};
	return { api, calls, pair };
}

describe("Pack keys: setting a key", () => {
	it("seals the key to the machine's public key, sends only the sealed text with the command id the seal binds to, and clears the field", async () => {
		const f = await fakeApi();
		const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
		await settle();
		await click(btn(m.host, /set anthropic/i));
		const input = m.host.querySelector("input[type=password]") as HTMLInputElement;
		assert.ok(input, "a password field opens");
		type(input, SECRET);
		await submit(m.host);
		await act(async () => { await tick(80); });
		assert.equal(f.calls.command.length, 1, text(m.host));
		const { path, body } = f.calls.command[0]!;
		assert.equal(path.id, "acme");
		assert.equal(body.kind, "key.set");
		assert.deepEqual(body.args, { slot: "anthropic" });
		assert.match(body.id ?? "", /^c-/);
		assert.ok(!JSON.stringify(f.calls.command).includes(SECRET), "the key value is not in the request");
		const opened = await unseal(f.pair.privateKeyPkcs8, body.sealed ?? "", { hostId: "acme", cmdId: body.id ?? "", slot: "anthropic" });
		assert.equal(opened.key, SECRET);
		assert.equal(m.host.querySelector("input[type=password]"), null, "the field is gone after saving");
		assert.ok(!text(m.host).includes(SECRET));
	});

	it("will not set a key while the machine has no public key, or its new key is not acknowledged yet", async () => {
		const none = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi({ noKey: true })).api });
		await settle();
		assert.equal(btn(none.host, /set anthropic/i).disabled, true);
		assert.match(text(none.host), /has not sent its public key yet/);
		unmountView();
		const changed = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi({ changed: true })).api });
		await settle();
		assert.equal(btn(changed.host, /set anthropic/i).disabled, true);
		assert.match(text(changed.host), /new key that is not acknowledged/);
	});

	it("treats the sealing probe as blocking until it has answered", async () => {
		const f = await fakeApi();
		const subtle = globalThis.crypto.subtle;
		const real = subtle.generateKey;
		(subtle as { generateKey: unknown }).generateKey = () => new Promise(() => undefined);
		try {
			const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
			await settle();
			assert.equal(btn(m.host, /set anthropic/i).disabled, true);
			assert.match(text(m.host), /Checking that this browser can seal keys/);
		} finally {
			(subtle as { generateKey: unknown }).generateKey = real;
		}
	});

	it("shows a changed key's fingerprint and acknowledges it after a confirm, then reloads", async () => {
		const f = await fakeApi({ changed: true });
		const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
		await settle();
		assert.match(text(m.host), new RegExp(await keyFingerprint(f.pair.publicKey)));
		await click(btn(m.host, /^acknowledge key$/i));
		assert.equal(f.calls.ack.length, 0, "one click only asks");
		await click(btn(m.host, /confirm acknowledge key/i));
		await act(async () => { await tick(40); });
		assert.deepEqual(f.calls.ack, [{ path: { id: "acme" }, body: { fingerprint: await keyFingerprint(f.pair.publicKey) } }]);
	});

	it("re-opens the row empty with a plain notice when the send fails, never keeping the value", async () => {
		const f = await fakeApi({ commandOk: false });
		const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: f.api });
		await settle();
		await click(btn(m.host, /set anthropic/i));
		type(m.host.querySelector("input[type=password]") as HTMLInputElement, SECRET);
		await submit(m.host);
		await act(async () => { await tick(80); });
		const again = m.host.querySelector("input[type=password]") as HTMLInputElement;
		assert.ok(again, "the field is open again");
		assert.equal(again.value, "");
		assert.match(text(m.host), /The key was not saved; enter it again/);
		assert.ok(!text(m.host).includes(SECRET));
	});

	it("is off while the hub is down", async () => {
		const connection = createConnectionStore();
		const m = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: (await fakeApi()).api, connection });
		await settle();
		connection.report("fail");
		await act(async () => { await tick(); });
		assert.equal(btn(m.host, /set anthropic/i).disabled, true);
	});
});
