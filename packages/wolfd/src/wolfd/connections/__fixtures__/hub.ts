import http from "node:http";

export async function fakeHub() {
  const hub = {
    down: false,
    stall: false,
    stalled: 0,
    refuseCatalogue: false,
    cataloguePosts: 0,
    heldCatalogue: undefined as Promise<void> | undefined,
    loseAcks: false,
    refuseOffers: false,
    changeQueries: [] as string[],
    publicKeys: [] as string[],
    changes: [] as Record<string, unknown>[],
    rules: [] as { id: string; service: "other" | "google"; allow: { tool: string; hash: string }[]; ask?: { tool: string; hash: string }[] }[],
    blocks: [] as { service: string; tool?: string }[],
    acks: [] as { changeId: string; body: unknown }[],
    catalogues: [] as { tools: { name: string }[] }[],
    statuses: [] as unknown[],
    url: "",
    close: async () => {},
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (hub.down) return void req.socket.destroy();
    const body = raw ? JSON.parse(raw) : {};
    const [path = "", query = ""] = req.url!.replace("/v1/wolves/w1/", "").split("?");
    if (path === "connection-changes") hub.changeQueries.push(query);
    const reply = (value: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (hub.stall && path === "connection-changes") {
      hub.stalled++;
      res.writeHead(200, { "content-type": "application/json" });
      return void res.write("{");
    }
    if (path.endsWith("/catalogue")) {
      hub.cataloguePosts++;
      const held = hub.heldCatalogue;
      hub.heldCatalogue = undefined;
      await held;
      if (hub.refuseCatalogue) return reply({ error: { code: "internal", message: "no" } }, 500);
    }
    if (path === "connection-key") {
      hub.publicKeys.push(body.publicKey);
      return reply({ fingerprint: "0123456789abcdef" });
    }
    if (path === "connection-changes") return reply({ changes: hub.changes });
    if (path === "connection-rules") {
      const asks = new URLSearchParams(query).get("include") === "ask";
      return reply({ connections: asks ? hub.rules : hub.rules.map(({ ask: _ask, ...r }) => r), blocks: hub.blocks });
    }
    const ack = /^connection-changes\/(.+)\/ack$/.exec(path);
    if (ack) {
      if (hub.loseAcks) return void req.socket.destroy();
      if (hub.refuseOffers && body.signIn) return reply({ error: { code: "invalid_request", message: "no" } }, 400);
      hub.acks.push({ changeId: ack[1]!, body });
      hub.changes = hub.changes.filter((c) => c.changeId !== ack[1]);
      return reply({ ok: true });
    }
    if (path.endsWith("/catalogue")) hub.catalogues.push(body);
    if (path.endsWith("/status")) hub.statuses.push(body);
    reply({ ok: true });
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
