import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KEEP_RUNS = 20;
const KEEP_MS = 7 * 86_400_000;
const MAX_POST = 256 * 1024;
const MAX_RUN = 20 * 1024 * 1024;

function prune(dir, now) {
  const runs = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ file: path.join(dir, f), at: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  runs.forEach((r, i) => {
    if (i >= KEEP_RUNS - 1 || now - r.at > KEEP_MS) fs.rmSync(r.file, { force: true });
  });
}

const jsonOf = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

export function createDebugCollector({ parse, dir, header, now = Date.now }) {
  let file;
  let size = 0;
  const append = (text) => {
    if (!file) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      prune(dir, now());
      const run = `${new Date(now()).toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
      const first = {
        v: 1,
        run,
        build: "next-dev",
        conditions: ["live-hub"],
        dataSize: null,
        ...header(),
        load: os.loadavg()[0],
        cpus: os.availableParallelism(),
        repeat: 1,
      };
      file = path.join(dir, `${run}.jsonl`);
      fs.writeFileSync(file, `${JSON.stringify(first)}\n`, { mode: 0o600 });
    }
    if (size + text.length > MAX_RUN) return false;
    size += text.length;
    fs.appendFileSync(file, text);
    return true;
  };
  const take = (values) => {
    const good = values.map((value) => parse(value)).filter(Boolean);
    const full = good.length > 0 && !append(good.map((r) => `${JSON.stringify(r)}\n`).join(""));
    return { accepted: good.length, full };
  };
  const answer = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const handle = (req, res) => {
    const route = `${req.method} ${(req.url ?? "").split("?")[0]}`;
    if (route === "GET /__debug/run") {
      if (!file) return answer(res, 404, { error: "no records yet: open the console of this slot" });
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
      return fs.createReadStream(file).pipe(res);
    }
    if (route !== "POST /__debug/records") return answer(res, 404, { error: "not found" });
    const chunks = [];
    let length = 0;
    req.on("data", (c) => {
      length += c.length;
      if (length <= MAX_POST) chunks.push(c);
    });
    req.on("end", () => {
      if (length > MAX_POST) return answer(res, 413, { error: "too large" });
      const sent = Buffer.concat(chunks).toString("utf8").split("\n").filter(Boolean);
      try {
        const { accepted, full } = take(sent.map(jsonOf));
        if (full) return answer(res, 507, { error: "run is full" });
        answer(res, 200, { accepted, rejected: sent.length - accepted });
      } catch {
        answer(res, 500, { error: "the run file cannot be written" });
      }
    });
  };
  const add = (values) => {
    try {
      take(values);
    } catch {}
  };
  return { handle, add };
}
