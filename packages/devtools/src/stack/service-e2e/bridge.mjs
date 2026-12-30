import net from "node:net";

export function bridge(listen, connect) {
  const open = new Set();
  const server = net.createServer((a) => {
    const b = net.connect(connect);
    for (const s of [a, b]) {
      open.add(s);
      s.on("error", () => void [a, b].forEach((x) => x.destroy())).on("close", () => open.delete(s));
    }
    a.pipe(b).pipe(a);
  });
  return new Promise((done) => server.listen(listen, () => done({ close: () => (server.close(), open.forEach((s) => s.destroy())) })));
}
