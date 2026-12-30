import http from "node:http";
import net from "node:net";

const MODEL_HOSTS = new Set(["api.anthropic.com:443", "console.anthropic.com:443", "platform.claude.com:443"]);

export function modelProxy(socket, log) {
  const server = http.createServer((_, res) => res.writeHead(403).end());
  server.on("connect", (req, client, head) => {
    client.on("error", () => {});
    if (!MODEL_HOSTS.has(req.url)) {
      log(`model proxy: refused ${req.url}`);
      return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
    const [host, port] = req.url.split(":");
    const upstream = net.connect(Number(port), host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
  });
  return new Promise((done) => server.listen(socket, () => done({ close: () => (server.closeAllConnections(), server.close()) })));
}
