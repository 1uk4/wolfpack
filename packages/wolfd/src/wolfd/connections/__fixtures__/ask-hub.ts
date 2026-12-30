/** A hub over HTTP with the connection routes and the four ask routes, as far as a wolf can see them. */
import http from "node:http";
import type { ConnectionRulesResponse, ToolAsk, ToolAskState } from "@wolfpack/protocol";

export async function fakeAskHub() {
  const hub = {
    url: "",
    rules: { connections: [], blocks: [] } as ConnectionRulesResponse,
    rulesDown: false,
    changes: [] as Record<string, unknown>[],
    asks: new Map<string, ToolAsk>(),
    reports: [] as unknown[],
    /** Answers every ask route with this instead: an older or failing hub. */
    askError: undefined as { status: number; message: string } | undefined,
    askRequests: 0,
    set(state: ToolAskState) {
      for (const ask of hub.asks.values()) ask.state = state;
    },
    states: () => [...hub.asks.values()].map((a) => a.state),
    close: async () => {},
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const { pathname, searchParams } = new URL(req.url!, "http://hub");
    const path = pathname.replace("/v1/wolves/w1/", "");
    const reply = (value: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const refuse = (status: number, message: string) => reply({ error: { code: status === 404 ? "not_found" : "conflict", message } }, status);
    if (path === "connection-rules") {
      if (hub.rulesDown) return refuse(500, "down");
      const known = searchParams.get("include") === "ask";
      return reply(known ? hub.rules : { ...hub.rules, connections: hub.rules.connections.map(({ ask: _ask, ...c }) => c) });
    }
    if (path === "connection-changes") return reply({ changes: hub.changes });
    const ack = /^connection-changes\/(.+)\/ack$/.exec(path);
    if (ack) hub.changes = hub.changes.filter((c) => c.changeId !== ack[1]);
    if (path === "connection-key") return reply({ fingerprint: "0123456789abcdef" });
    const route = /^tool-asks(?:\/([^/]+)\/(claim|result))?$/.exec(path);
    if (!route) return reply({ ok: true });
    hub.askRequests++;
    if (hub.askError) return refuse(hub.askError.status, hub.askError.message);
    const [, id, verb] = route;
    if (!id) {
      if (req.method === "GET") return reply({ asks: [...hub.asks.values()] });
      const open = [...hub.asks.values()].find((a) => a.digest === body.digest && ["pending", "approved", "sending"].includes(a.state));
      const ask: ToolAsk = open ?? {
        id: `ask-${hub.asks.size + 1}`,
        action: body.action,
        digest: body.digest,
        ...(body.thread ? { thread: body.thread } : {}),
        state: "pending",
        filedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-02T00:00:00.000Z",
      };
      hub.asks.set(ask.id, ask);
      return reply({ ask });
    }
    const ask = hub.asks.get(id);
    if (!ask) return refuse(404, "no such request");
    if (verb === "claim") {
      if (ask.state !== "approved" && !(ask.state === "sending" && ask.attempt === body.attempt)) return refuse(409, `this request is ${ask.state}`);
      Object.assign(ask, { state: "sending", attempt: body.attempt });
    } else {
      ask.state = body.state;
      hub.reports.push(body);
    }
    reply({ ask });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  hub.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  hub.close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  return hub;
}
