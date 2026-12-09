/**
 * Front for a static-shell slot: one port that serves the console UI from `next dev static-shell` (internal port, HMR websocket included)
 * and sends the hub's API paths (/v1, /healthz) to the hub, adding the slot's token only when the browser sent no Authorization of its own.
 * Node builtins only. The token is read from the argument and goes nowhere but the upstream header.
 */
import http from "node:http";

const API = /^\/(v1|healthz)(\/|\?|$)/;
export const isApiPath = (url) => API.test(url);

/** → http.Server (not listening). `ui` = {host, port} of next dev; `hub` = {url, token?}. */
export function createSlotProxy({ ui, hub }) {
	const hubUrl = new URL(hub.url);
	const target = (url) => (isApiPath(url) ? { host: hubUrl.hostname, port: Number(hubUrl.port) || (hubUrl.protocol === "https:" ? 443 : 80) } : ui);
	const server = http.createServer((req, res) => {
		const api = isApiPath(req.url ?? "/");
		const headers = { ...req.headers };
		if (api) {
			headers.host = hubUrl.host;
			if (hub.token && !headers.authorization) headers.authorization = `Bearer ${hub.token}`;
		}
		const up = http.request({ ...target(req.url ?? "/"), path: req.url, method: req.method, headers }, (r) => {
			res.writeHead(r.statusCode ?? 502, r.headers);
			r.pipe(res);
		});
		up.on("error", () => {
			if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
			res.end("slot upstream unavailable");
		});
		res.on("close", () => up.destroy());
		req.pipe(up);
	});
	server.on("upgrade", (req, socket, head) => {
		const t = target(req.url ?? "/");
		const up = http.request({ ...t, path: req.url, method: req.method, headers: req.headers });
		up.on("upgrade", (r, s, h) => {
			socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
			if (h.length) socket.write(h);
			s.pipe(socket).pipe(s);
			s.on("error", () => socket.destroy());
			socket.on("error", () => s.destroy());
		});
		up.on("error", () => socket.destroy());
		up.end(head);
	});
	return server;
}
