import http from "node:http";

export async function fakeGoogleAuth() {
  const state = {
    granted: undefined as string | undefined,
    issued: 0,
    revoked: [] as string[],
    origin: "",
    close: async () => {},
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    if (req.url === "/revoke") {
      state.revoked.push(form.get("token") ?? "");
      return void res.writeHead(200).end();
    }
    const n = ++state.issued;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        token_type: "Bearer",
        access_token: `access-secret-${n}`,
        refresh_token: `refresh-secret-${n}`,
        expires_in: 3600,
        ...(state.granted === undefined ? {} : { scope: state.granted }),
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  state.origin = `http://google.test:${(server.address() as { port: number }).port}`;
  state.close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  return state;
}
