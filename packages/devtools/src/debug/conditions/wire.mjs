import http from "node:http";
import net from "node:net";

const listen = (server, port) => new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));

export async function createDelay({ port, to, delayMs, bytesPerSecond = Infinity }) {
  const open = new Set();
  let held = 0;
  const pass = (from, onto, count) => {
    const queue = [];
    let free = 0;
    let last = 0;
    const drain = () => {
      while (queue.length && queue[0].at <= performance.now()) queue.shift().run();
      if (queue.length) setTimeout(drain, queue[0].at - performance.now());
    };
    const later = (run, bytes = 0) => {
      const now = performance.now();
      free = Math.max(free, now) + (bytes / bytesPerSecond) * 1000;
      last = Math.max(last, free + delayMs);
      if (queue.push({ at: last, run }) === 1) setTimeout(drain, last - now);
    };
    from.on("data", (chunk) => (count && held++, later(() => onto.destroyed || onto.write(chunk), chunk.length)));
    from.on("end", () => later(() => onto.end()));
  };
  const server = net.createServer({ allowHalfOpen: true }, (a) => {
    const b = net.connect({ host: "127.0.0.1", port: to, allowHalfOpen: true });
    for (const s of [a, b]) {
      open.add(s);
      s.on("error", () => (a.destroy(), b.destroy())).on("close", () => open.delete(s));
    }
    pass(a, b, false);
    pass(b, a, true);
  });
  await listen(server, port);
  return { held: () => held, close: () => new Promise((done) => (server.close(done), open.forEach((s) => s.destroy()))) };
}

function isLive(block) {
  try {
    return JSON.parse(/^data: ?(.*)$/m.exec(block)[1]).type !== "snapshot";
  } catch {
    return false;
  }
}

export async function createEventTap({ port, upstream, faults, pingMs = 25_000 }) {
  let on = true;
  const edit = (block, res, at = 0) => {
    const fault = faults[at];
    if (res.destroyed || res.writableEnded) return false;
    if (!fault || !on) return !res.muted && (res.write(`${block}\n\n`), true);
    let sent = false;
    const send = (next) => (sent = edit(next, res, at + 1));
    send.to = res;
    fault.event(block, (res.sends[at] ??= send), () => res.destroy());
    return true;
  };
  const server = http.createServer((req, res) => {
    const up = http.request(new URL(req.url, upstream), { method: req.method, headers: req.headers, agent: false }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      if (!/^text\/event-stream/.test(r.headers["content-type"] ?? "") || !/^\/v1\/threads\/[^/]+\/stream/.test(req.url)) return void r.pipe(res);
      res.sends = [];
      for (const fault of faults) fault.opened?.();
      res.flushHeaders();
      let rest = "";
      r.setEncoding("utf8");
      r.on("data", (chunk) => {
        const blocks = (rest + chunk).split("\n\n");
        rest = blocks.pop();
        for (const block of blocks) {
          if (isLive(block)) edit(block, res);
          else if (!res.destroyed && !res.muted) res.write(`${block}\n\n`);
          else if (!res.destroyed && res.onPing && !/^data:/m.test(block)) {
            res.write(`${block}\n\n`);
            res.onPing();
          }
        }
      });
      r.on("end", () => {
        for (const fault of faults) fault.flush?.();
        if (!res.muted) return void res.end();
        if (!res.onPing || res.destroyed) return;
        const ping = setInterval(() => (res.write(": ping\n\n"), res.onPing()), pingMs);
        res.on("close", () => clearInterval(ping));
      });
      r.on("error", () => res.destroy());
    });
    up.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  await listen(server, port);
  return {
    port,
    stop: () => (on = false),
    close: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}
