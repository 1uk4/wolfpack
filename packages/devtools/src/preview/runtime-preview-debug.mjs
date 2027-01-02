import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KEEP_RUNS = 20;
const KEEP_MS = 7 * 86_400_000;
const MAX_POST = 256 * 1024;
const MAX_RUN = 20 * 1024 * 1024;

export function codeAt(cwd, leaveOut) {
  const git = (at, ...args) => execFileSync("git", args, { cwd: at, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 });
  try {
    const root = git(cwd, "rev-parse", "--show-toplevel").trim();
    const inside = leaveOut && path.relative(root, fs.existsSync(leaveOut) ? fs.realpathSync(leaveOut) : path.resolve(leaveOut));
    const paths = ["--", ".", ...(inside && !inside.startsWith("..") ? [`:(exclude)${inside}`] : [])];
    const commit = git(root, "rev-parse", "--short=12", "HEAD").trim();
    if (!git(root, "status", "--porcelain", ...paths)) return { commit, dirty: false };
    const hash = createHash("sha256").update(git(root, "diff", "HEAD", "--binary", "--no-ext-diff", "--no-textconv", ...paths));
    for (const name of git(root, "ls-files", "-z", "--others", "--exclude-standard", ...paths)
      .split("\0")
      .filter(Boolean)) {
      const full = path.join(root, name);
      const stat = fs.lstatSync(full);
      const content = stat.isSymbolicLink() ? fs.readlinkSync(full) : stat.isFile() ? fs.readFileSync(full) : "";
      hash.update(`\0${name}\0${content.length}\0`).update(content);
    }
    return { commit, dirty: true, tree: hash.digest("hex").slice(0, 16) };
  } catch {
    return { commit: null, dirty: null };
  }
}

const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const heldByAnother = (file) => {
  const pid = Number(/Z-(\d+)\.jsonl$/.exec(file)?.[1]);
  return pid > 0 && pid !== process.pid && running(pid);
};

function prune(dir, now) {
  const runs = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ file: path.join(dir, f), at: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  runs.forEach((r, i) => {
    if ((i >= KEEP_RUNS - 1 || now - r.at > KEEP_MS) && !heldByAnother(r.file)) fs.rmSync(r.file, { force: true });
  });
}

const jsonOf = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

const VIEWS = { "GET /__debug/page": ["html", "text/html"], "GET /__debug/report": ["text", "text/plain"] };
const PAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

export function createDebugCollector({ parse, render, saved, dir, header, now = Date.now }) {
  let file;
  let first;
  let size = 0;
  let full = false;
  const create = () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!first) {
      prune(dir, now());
      const run = `${new Date(now()).toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
      first = {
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
    }
    fs.writeFileSync(file, `${JSON.stringify(first)}\n`, { mode: 0o600, flag: "wx" });
    size = 0;
    full = false;
  };
  const put = (text) => {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND);
    try {
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
  };
  const dropped = (src) => put(`${JSON.stringify({ v: 1, t: now(), src, kind: "count", name: "recorder.dropped" })}\n`);
  const append = (records) => {
    if (!first) create();
    else if (!fs.existsSync(file)) {
      create();
      dropped(records[0].src);
    }
    if (full) return false;
    const text = records.map((r) => `${JSON.stringify(r)}\n`).join("");
    if (size + text.length > MAX_RUN) {
      full = true;
      dropped(records[0].src);
      return false;
    }
    size += text.length;
    put(text);
    return true;
  };
  const take = (values) => {
    const good = values.map((value) => parse(value)).filter(Boolean);
    const refused = good.length > 0 && !append(good);
    return { accepted: good.length, full: refused };
  };
  const answer = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const show = (res, [format, type]) => {
    if (!render) return answer(res, 404, { error: "this worktree's debug package cannot render a page: build it" });
    try {
      const body = render(saved ? saved() : file ? [fs.readFileSync(file, "utf8")] : [], format);
      res.writeHead(200, { ...PAGE_HEADERS, "content-type": `${type}; charset=utf-8` });
      res.end(body);
    } catch {
      answer(res, 500, { error: "the run cannot be shown" });
    }
  };
  const handle = (req, res) => {
    const route = `${req.method} ${(req.url ?? "").split("?")[0]}`;
    if (Object.hasOwn(VIEWS, route)) return show(res, VIEWS[route]);
    if (route === "GET /__debug/run") {
      if (!file) return answer(res, 404, { error: "no records yet: open the console of this slot" });
      const stream = fs.createReadStream(file);
      stream.once("error", () => (res.headersSent ? res.destroy() : answer(res, 404, { error: "the run file is gone" })));
      stream.once("open", () => {
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
        stream.pipe(res);
      });
      return;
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
