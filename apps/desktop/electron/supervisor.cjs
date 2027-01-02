/**
 * The app's own runtime supervisor (work-wolfpack-wOBXF9f): hubd, workerd and (through workerd) one wolfd per wolf,
 * all children of the Electron main process, all on this Mac, all run with Electron's own Node (ELECTRON_RUN_AS_NODE=1).
 *
 *   const sup = createSupervisor({ stateDir, wolvesDir, runtimeDir, nodeBin, apiKey });
 *   await sup.start();   // first run writes pack state, models.json, the default wolf and the 0600 key file (keys.env)
 *   sup.urls.workerd     // http://127.0.0.1:<port>  (the wolf's /v1 for the console)
 *   await sup.stop();    // SIGTERM every child, wait, SIGKILL the rest
 *
 * No Electron imports: the module is driven from a plain Node test. `runtimeDir` holds the bundles from
 * apps/desktop/scripts/build-runtime.mjs. Ports are free ports picked at start (listen on 0), so the owner's dev stack
 * (7141, 3142, 3150, 3210, 3230) is never in the way. Children get an allowlisted env (no HTTPS_PROXY, no ANTHROPIC_*, no
 * GITHUB_TOKEN from the owner's shell); the API key goes only to workerd (and so to its wolfd) and hubd (its curator calls Haiku), never to argv, and is
 * redacted from any child output we log. The bundles exit by themselves when this process dies (WOLFPACK_EXIT_WITH_PARENT).
 */
const { spawn, execFile, execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const { ensureWorkAccess, wolfYamlLists } = require("./work-access.cjs"); // WORK_ENDPOINT / WORK_TOKEN in the wolf's .env (work-wolfpack-ZQDxB3j)
const { KEYS_FILE: KEY_FILE, ANTHROPIC_ENV, DEEPGRAM_ENV, readKey, writeKey, keyProblem } = require("./key-file.cjs"); // keys.env (ANTHROPIC_API_KEY=…), mode 0600, in the pack state dir; workerd and the console read it too
// Model names live here (and only here): update them in this block when a model is retired.
const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-5-5";

const TAIL_LINES = 20;
const CONSOLE_TOKEN_FILE = "console-hub-token.json"; // { token }, mode 0600: the app console's own loopback token for its hubd
const HUB_TOKEN_FILE = "hub-token.json"; // { token }, mode 0600: the wolf's loopback token for this app's own hubd
const DEFAULT_WINDOW_MAX = 5; // curator ticks (one contribution each) per curation window
const WINDOW_TIMEOUT_MS = 20 * 60_000;
const WINDOW_CODE_FRESH_MS = 5 * 60_000; // hubd gives a pairing code 10 minutes

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

/** The port picked last time when it is still free (a restart keeps the console server's URLs valid), else a new free port. */
const reuseOrFreePort = async (prev, pickFree = freePort) => {
  if (prev) {
    const ok = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.listen(prev, "127.0.0.1", () => srv.close(() => resolve(true)));
    });
    if (ok) return prev;
  }
  return pickFree();
};

const tier = (model) => ({ model, modelSource: "default", provider: "anthropic", piModel: `anthropic/${model}` });

/** Sonnet answers the chat; Haiku does memory and curation work. */
function modelsJson() {
  return {
    location: "local",
    transport: "api",
    transportSource: "default",
    tiers: { main: tier(SONNET), smart: tier(HAIKU), fast: tier(HAIKU) },
    steps: {},
    warnings: [],
  };
}

/** Default wolf: memory, KB and work items on, no browser tool. */
function wolfYaml(name, dir, domains) {
  return [
    `id: ${name}`,
    `name: ${name}`,
    `workspaces: [${domains.map((d) => d.name).join(", ")}]`,
    `cwd: ${path.join(dir, "workspace")}`,
    "extensions: [memory]",
    "memory:",
    "  live: true",
    "  defaultDomain: personal",
    "",
  ].join("\n");
}

function writeIfMissing(file, text) {
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * workerd splits --wolfd on whitespace with no quoting, and the app's state dir has spaces ("Application Support"),
 * so the command cannot be an absolute path there. The shim is a static script in <stateDir>/bin; workerd runs with that
 * folder as its cwd and is told `./wolfd-shim` (workerd's wolfd children inherit its cwd). The shim reads the real
 * node and wolfd paths from env. Written to a temp name then renamed, so a running workerd never sees a half file.
 */
function ensureShim(stateDir) {
  const dir = path.join(stateDir, "bin");
  const file = path.join(dir, "wolfd-shim");
  const body = '#!/bin/sh\nexec "$WOLFPACK_APP_NODE" "$WOLFPACK_APP_WOLFD" "$@"\n';
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== body) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body, { mode: 0o700 });
    fs.renameSync(tmp, file);
  }
  return { dir, command: "./wolfd-shim" };
}

/** HTTPS_PROXY, HTTP_PROXY, NO_PROXY in both cases, when set in the app's own environment. */
function proxyEnv() {
  const out = {};
  for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]) for (const n of [k, k.toLowerCase()]) if (process.env[n]) out[n] = process.env[n];
  return out;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The one case where `hubd tokens owner` changes nothing. Read from the store each launch, never remembered, so restored or reset data is promoted again. */
function isOwnerAlready(tokenFile, storeFile) {
  try {
    const hash = createHash("sha256")
      .update(JSON.parse(fs.readFileSync(tokenFile, "utf8")).token)
      .digest("hex");
    return JSON.parse(fs.readFileSync(storeFile, "utf8")).tokens.find((t) => t.hash === hash)?.isOwner === true;
  } catch {
    return false;
  }
}

function createSupervisor(opts) {
  const { stateDir, wolvesDir, runtimeDir, nodeBin, wolfName = "wolf" } = opts;
  // The wizard's domains ({ name, description }); `personal` alone when none are given.
  const domains = opts.domains?.length ? opts.domains : [{ name: "personal", description: "" }];
  const log = opts.log ?? (() => {});
  // Test seam: opts.pickPort(freePort) may return a port (e.g. one already taken) in place of a free one.
  const pickFree = () => (opts.pickPort ? opts.pickPort(freePort) : freePort());
  const MAX_BIND_ATTEMPTS = 3; // a port taken between pick and bind: pick a new one and relaunch, this many tries in all
  // Allowlist, not process.env: nothing from the owner's shell (proxy, ANTHROPIC_*, tokens) reaches a child.
  const base = (extra) => ({
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: process.env.HOME ?? os.homedir(),
    TMPDIR: os.tmpdir(),
    LANG: process.env.LANG ?? "en_US.UTF-8",
    ELECTRON_RUN_AS_NODE: "1",
    WOLFPACK_EXIT_WITH_PARENT: "1",
    WOLFPACK_HOME: stateDir,
    WORKERD_CONFIG_DIR: path.join(stateDir, "workerd"),
    // App-owned, not dirname(wolvesDir): that is the owner's home, and the root is read by hubd's live-mirror guard and the KB den fallback.
    WOLFPACK_WOLVES_ROOT: path.join(stateDir, "wolves-root"),
    WOLFPACK_WOLVES_DIR: wolvesDir,
    WOLFPACK_KB_OPS: path.join(stateDir, "kb", "ops"),
    ...(opts.extraEnv ?? {}), // test seam: e.g. WOLFPACK_EMBED_URL at a dead port to prove nothing calls Ollama
    ...extra,
  });
  const children = new Map();
  let stopping = false; // set by stop(), cleared by the next start(): a quit during start must not respawn anything
  const stoppedError = () => Object.assign(new Error("supervisor stopped"), { stopped: true });
  const cliCalls = new Set(); // pids of running hubd CLI calls
  let windowCode = null;
  let secrets = []; // keys.env's Anthropic and Deepgram values as of the last (re)start, for log redaction
  const readSecrets = () => [ANTHROPIC_ENV, DEEPGRAM_ENV].map((n) => readKey(path.join(stateDir, KEY_FILE), n)).filter(Boolean);
  // hubd reads its key only at launch. changeKey restarts hubd (sup.restart("hubd")); a key saved in Pack → Keys (workerd writes
  // keys.env) is noticed by the poll below, which restarts hubd the same way. Held in memory only, never logged.
  let hubHadKey = false;
  let hubKey = ""; // the Anthropic key hubd was started with
  let hubPending = 0; // hubd restarts queued or running (counted from the sup.restart call): hubd is going down or booting, so curate() must not signal it
  let keysMtime = 0;
  const hubDir = path.join(stateDir, "hub");
  const listeners = new Set();
  let wolfUp = false; // cached: the default wolf is online (set after bring-up, refreshed by a slow poll)
  let lastRunning = false;
  const changed = () => {
    const r = sup.status().running;
    if (r === lastRunning) return;
    lastRunning = r;
    for (const cb of listeners)
      try {
        cb(r);
      } catch {
        /* a listener must not break the supervisor */
      }
  };
  let curatorOn = false;
  let embedEnv = {};
  let windowRunning = false;
  let hubToken = "";
  let workEnv = {}; // WORK_ENDPOINT / WORK_TOKEN for the wolf's task tools, handed to workerd (its wolfd inherits them)
  const curateWaiters = new Set(); // done() of each pending curate(): stop() and hubd's exit resolve them
  const endCurate = (why) => {
    for (const f of [...curateWaiters]) f({ skipped: why });
    windowRunning = false;
  };
  const redact = (s) => [...secrets, hubToken, sup.consoleToken].reduce((t, v) => (v ? t.split(v).join("[redacted]") : t), s);
  const sup = { urls: {}, ports: {}, wolfDir: path.join(wolvesDir, wolfName), pids: () => [...children.values()].map((c) => c.pid) };

  function setup() {
    const wolfDir = sup.wolfDir;
    for (const d of [
      stateDir,
      wolvesDir,
      path.join(stateDir, "wolves-root"),
      path.join(stateDir, "kb", "ops"),
      path.join(stateDir, "kb", "base"),
      path.join(wolfDir, "workspace"),
      path.join(wolfDir, "den", "extensions"),
      path.join(stateDir, "plugins"),
    ])
      fs.mkdirSync(d, { recursive: true });
    fs.chmodSync(stateDir, 0o700);
    fs.chmodSync(wolfDir, 0o700);
    writeIfMissing(path.join(wolfDir, "models.json"), JSON.stringify(modelsJson(), null, 2));
    // hubd's curator keeps its own api/Haiku tiers: moving the wolf to a plug-in (edits models.json) never touches curation.
    writeIfMissing(path.join(wolfDir, "models.curator.json"), JSON.stringify(modelsJson(), null, 2));
    writeIfMissing(path.join(wolfDir, "wolf.yaml"), wolfYaml(wolfName, wolfDir, domains));
    // hubd's one-time registry seed (read only while the hub has no registry yet): the domains, plus the wolf.yaml above.
    const seedDir = path.join(stateDir, "seed");
    fs.mkdirSync(seedDir, { recursive: true });
    // JSON strings are valid YAML scalars, so a description needs no escaping of its own.
    // A kept wolf folder whose wolf.yaml already lists the wolf-named default domain (ensureWorkAccess added it earlier) meeting a fresh hub: seed it too,
    // because hubd refuses a seed that lacks a domain the wolf lists.
    const seeded =
      !domains.some((d) => d.name === wolfName) && wolfYamlLists(path.join(wolfDir, "wolf.yaml"), wolfName)
        ? [...domains, { name: wolfName, description: "" }]
        : domains;
    const domainLines = seeded.flatMap((d) => (d.description ? [`  ${d.name}:`, `    description: ${JSON.stringify(d.description)}`] : [`  ${d.name}: {}`]));
    fs.writeFileSync(path.join(seedDir, "domains.yaml"), ["domains:", ...domainLines, ""].join("\n"));
    const ext = path.join(wolfDir, "den", "extensions", "wolfpack-memory");
    fs.mkdirSync(ext, { recursive: true });
    fs.copyFileSync(path.join(runtimeDir, "extensions", "wolfpack-memory", "index.js"), path.join(ext, "index.js"));
    const keyFile = path.join(stateDir, KEY_FILE);
    if (opts.apiKey) {
      // an existing key wins: the wizard (or an earlier run) owns it
      if (!readKey(keyFile, ANTHROPIC_ENV)) {
        writeKey(keyFile, ANTHROPIC_ENV, opts.apiKey); // throws (without the key) when keys.env exists but cannot be read
      }
    }
    return keyFile;
  }

  /** One hubd command line call, off the main thread. Rejects only when the supervisor stopped meanwhile. */
  function hubdCli(args) {
    if (stopping) return Promise.reject(stoppedError());
    return new Promise((resolve, reject) => {
      const child = execFile(nodeBin, [path.join(runtimeDir, "hubd.mjs"), ...args], { env: base({}), encoding: "utf8" }, (err, stdout, stderr) => {
        cliCalls.delete(child.pid);
        if (stopping) return reject(stoppedError());
        resolve({ error: typeof err?.code === "string" ? err : undefined, status: err ? err.code : 0, stdout, stderr });
      });
      if (child.pid) cliCalls.add(child.pid);
    });
  }

  /** `says` is what the child prints on stdout once it holds its port: the only proof that whoever answers there is that child. */
  function launch(name, entry, args, env, cwd, says) {
    if (stopping) throw stoppedError();
    const child = spawn(nodeBin, [path.join(runtimeDir, entry), ...args], { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    const rec = { name, pid: child.pid, kill: (s) => child.kill(s), tail: [], exited: false, listening: false, lineWaiters: new Set() };
    children.set(name, rec);
    const onData = (b) => {
      for (const raw of String(b).split("\n")) {
        if (!raw.trim()) continue;
        const l = redact(raw);
        rec.tail.push(l);
        if (rec.tail.length > TAIL_LINES) rec.tail.shift();
        log(`${name}: ${l}`);
        for (const w of rec.lineWaiters) w(l);
      }
    };
    rec.closed = new Promise((resolve) => child.once("close", resolve)); // "exit" can come before the last output is read
    let out = "";
    child.stdout.on("data", (b) => {
      if (rec.listening) return;
      out += b;
      rec.listening = out.includes(says);
      out = out.slice(-says.length);
    });
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, sig) => {
      rec.exited = true;
      log(`${name} exited (code=${code} signal=${sig})`);
      if (children.get(name) === rec) children.delete(name); // a restarted child must not be dropped by its predecessor's late exit
      if (name === "workerd" && !children.has("workerd")) wolfUp = false;
      if (name === "hubd") endCurate("hubd stopped");
      changed();
    });
    return rec;
  }

  /** Poll fn until true. Rejects at once if `rec` (the child being waited on) has exited, with its last output lines. */
  async function until(fn, what, rec, ms = 60_000) {
    const end = Date.now() + ms;
    const fail = (why) => {
      const e = new Error(`${what} ${why}${rec?.tail.length ? `. Last output:\n${rec.tail.join("\n")}` : ""}`);
      e.bind = !!rec && rec.tail.some((l) => /listen EADDRINUSE/.test(l)); // only a taken port is worth a retry on new ports; any other early exit fails with its own reason
      return e;
    };
    for (;;) {
      if (stopping) throw stoppedError();
      if (rec?.exited) {
        await Promise.race([rec.closed, new Promise((r) => setTimeout(r, 1000))]); // the EADDRINUSE line may still be in the pipe
        throw fail("exited before it came up");
      }
      try {
        if (await fn()) return;
      } catch {
        /* not up yet */
      }
      if (rec?.tail.some((l) => /listen EADDRINUSE/.test(l))) throw fail("could not bind its port");
      if (Date.now() > end) throw fail("did not come up");
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  // Never asks the port before `rec` says it holds it: another server can have taken it, and a 200 from that one must not get our secrets.
  const healthy = (url, rec) => async () => rec.listening && (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) })).ok; // a server that accepts but never answers must not hang the wait

  /**
   * A single-use pairing code for an OWNER console token (this app is its own hub's owner: domain writes, key acks and approvals need one), from the hubd CLI (file based: hubd is not up yet). Null when a token is already stored.
   * Safe to run again on a start retry: a token file that was redeemed is skipped, and a fresh code is minted only while none is stored.
   */
  async function mintHubToken(hubDir, fileName = HUB_TOKEN_FILE, label = "wolf") {
    const file = path.join(stateDir, fileName);
    if (fs.existsSync(file)) {
      try {
        if (typeof JSON.parse(fs.readFileSync(file, "utf8")).token === "string") return null;
      } catch {}
      // Unreadable (corrupt, empty, no token): set it aside, never delete it, and mint a fresh one.
      fs.renameSync(file, `${file}.bad-${Date.now()}`);
      log(`${fileName} was unreadable: set aside, minting a new token`);
    }
    const r = await hubdCli(["pair", "--kind", "console", "--owner", "--label", label, "--data-dir", hubDir]);
    const m = /pairing code: (\S+)/.exec(`${r.stdout}`);
    if (!m) throw new Error(`could not mint the ${label}'s hub token: ${redact(String(r.stderr || r.stdout).split("\n")[0])}`);
    return m[1];
  }

  /**
   * Make the app's OWN hub tokens owner devices, matched by their secret (the token in hub-token.json / console-token.json against the hash in the hub's
   * token store, via `hubd tokens owner --token-file`), never by label: a phone paired as "wolf phone" must stay a plain device. An app first started at 0.4.0
   * minted these two without --owner and keeps them in state/ (mintHubToken skips a stored token), so hubd answers 403 to the wolf-named domain create
   * (server.ts registryDispatch: domains need an owner device) and work items never start. Host CLI, hubd not up yet. Idempotent. A first-ever start
   * (no token files, no token store yet) does nothing and creates nothing; a failure is logged and the start carries on.
   */
  async function promoteAppTokens(hubDir) {
    const store = path.join(hubDir, "auth", "tokens.json");
    if (!fs.existsSync(store)) return;
    for (const [fileName, label] of [
      [HUB_TOKEN_FILE, "wolf"],
      [CONSOLE_TOKEN_FILE, "console"],
    ]) {
      const file = path.join(stateDir, fileName);
      if (!fs.existsSync(file) || isOwnerAlready(file, store)) continue;
      const r = await hubdCli(["tokens", "owner", "--token-file", file, "--data-dir", hubDir]);
      if (r.error || r.status !== 0)
        log(`could not make the app's ${label} hub token an owner device: ${redact(String(r.error?.message || r.stderr || r.stdout).split("\n")[0])}`);
      else if (/promoted/.test(String(r.stdout))) log(`the app's ${label} hub token is now an owner device (it was minted without that at 0.4.0)`);
    }
  }

  /** Trade the code for the token (once) and keep it in a 0600 file; later starts read it back. */
  async function redeemHubToken(hubUrl, code, fileName = HUB_TOKEN_FILE, label = "wolf") {
    const file = path.join(stateDir, fileName);
    if (!code) return JSON.parse(fs.readFileSync(file, "utf8")).token;
    const res = await fetch(`${hubUrl}/v1/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, label }) });
    if (!res.ok) throw new Error(`hubd refused the ${label}'s pairing code (${res.status})`);
    const { token } = await res.json();
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ token }), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
    return token;
  }

  /**
   * True when hubd answers 401 to this token (unknown to it: the hub's data dir was reset). One cheap authenticated read; hubd authenticates
   * before it checks a token's kind, so a worker token gets 403 here (valid, just not allowed) and only an unknown token gets 401.
   * Any other outcome (network error, 5xx) counts as accepted: never throw a working token away on a hiccup.
   */
  async function hubRejects(hubUrl, token) {
    try {
      const res = await fetch(`${hubUrl}/v1/machines/keys`, { headers: { authorization: `Bearer ${token}` } });
      return res.status === 401;
    } catch {
      return false;
    }
  }

  /** Redeem a fresh code, or reuse the stored token; a stored token hubd rejects is set aside (`.stale-<ts>`, never deleted) and replaced. */
  async function redeemOrRepair(hubUrl, code, fileName, label) {
    if (code) return redeemHubToken(hubUrl, code, fileName, label);
    const file = path.join(stateDir, fileName);
    const token = JSON.parse(fs.readFileSync(file, "utf8")).token;
    if (!(await hubRejects(hubUrl, token))) return token;
    fs.renameSync(file, `${file}.stale-${Date.now()}`);
    log(`${fileName} is not accepted by hubd (its data was reset): set aside, pairing again`);
    return redeemHubToken(hubUrl, await mintHubToken(hubDir, fileName, label), fileName, label);
  }

  /** This Mac's id in its own pack: the short hostname, lowercased, in the hub's machine-id charset; `this-mac` when nothing usable is left. */
  const machineId = () => {
    // Once registered, the hub knows this Mac under its stored host id: a renamed Mac keeps reporting under that one.
    try {
      const stored = JSON.parse(fs.readFileSync(path.join(stateDir, "workerd", "hub.json"), "utf8")).hostId;
      if (typeof stored === "string" && stored) return stored;
    } catch {}
    const id = String((opts.hostname ?? os.hostname)())
      .split(".")[0]
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+/, "")
      .slice(0, 64)
      .replace(/-+$/, "");
    return id || "this-mac";
  };

  /**
   * Register this Mac with the app's own hubd: workerd joins a hub only through <stateDir>/workerd/hub.json { hubUrl, token, hostId }.
   * A stored file is kept (only hubUrl is rewritten, hubd's port can move); an unreadable one is set aside, never deleted; otherwise
   * a worker pairing code bound to this Mac's id is minted from the hubd CLI and redeemed at POST /v1/pair.
   */
  async function ensureWorkerHub(hubUrl) {
    const dir = path.join(stateDir, "workerd");
    const file = path.join(dir, "hub.json");
    const write = (cfg) => {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file);
    };
    let id = machineId();
    if (fs.existsSync(file)) {
      let j = null;
      try {
        j = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {}
      if (j && typeof j.token === "string" && typeof j.hostId === "string") {
        if (!(await hubRejects(hubUrl, j.token))) {
          if (j.hubUrl !== hubUrl) write({ hubUrl, token: j.token, hostId: j.hostId });
          return;
        }
        // hubd's data was reset: the token is unknown to it. Keep the stored host id, pair again.
        // Pairing never fails on a repeated host id (hubd's redeem has no uniqueness check), so a crash between redeem and write is
        // harmless: the next start finds no file and pairs again; it only leaves one unused worker token in the hub.
        id = j.hostId;
        fs.renameSync(file, `${file}.stale-${Date.now()}`);
        log("workerd/hub.json holds a token hubd does not accept: set aside, registering this Mac again");
      } else {
        fs.renameSync(file, `${file}.bad-${Date.now()}`);
        log("workerd/hub.json was unreadable: set aside, registering this Mac again");
      }
    }
    const r = await hubdCli(["pair", "--kind", "worker", "--host-id", id, "--label", id, "--data-dir", hubDir]);
    const m = /pairing code: (\S+)/.exec(`${r.stdout}`);
    if (!m) throw new Error(`could not mint this Mac's worker token: ${redact(String(r.stderr || r.stdout).split("\n")[0])}`);
    const res = await fetch(`${hubUrl}/v1/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: m[1], label: id, kind: "worker" }),
    });
    if (!res.ok) throw new Error(`hubd refused this Mac's pairing code (${res.status})`);
    const body = await res.json();
    if (typeof body.token !== "string" || !body.hostId) throw new Error("hubd's pairing answer had no token or host id");
    write({ hubUrl, token: body.token, hostId: body.hostId });
  }

  async function bringUp(keyFile) {
    const hubPort = await reuseOrFreePort(sup.ports.hubd, pickFree);
    const workerdPort = await reuseOrFreePort(sup.ports.workerd, pickFree);
    sup.ports = { hubd: hubPort, workerd: workerdPort };
    sup.urls = { hubd: `http://127.0.0.1:${hubPort}`, workerd: `http://127.0.0.1:${workerdPort}` };
    // hubd: the app's own hub. Its curator timer is OFF (HUBD_CURATOR_POLL_MS=0): the gate in main.cjs decides when, and
    // sup.curate() sends SIGUSR2 for one bounded window. Needs the local embedding model, else curation is off (logged).
    const modelDir = opts.embedModelDir || process.env.WOLFPACK_APP_EMBED_MODEL_DIR || "";
    curatorOn = !!modelDir && fs.existsSync(path.join(modelDir, "model.onnx"));
    if (!curatorOn)
      log(modelDir ? `KB curation is off: no model.onnx in ${modelDir}` : "KB curation is off: no embedding model dir (WOLFPACK_APP_EMBED_MODEL_DIR)");
    // Half the cores for the embedder, so the laptop stays responsive.
    embedEnv = curatorOn
      ? {
          WOLFPACK_EMBED_PROVIDER: "onnx",
          WOLFPACK_EMBED_MODEL_DIR: modelDir,
          WOLFPACK_EMBED_THREADS: String(opts.embedThreads ?? Math.max(1, Math.floor(os.cpus().length / 2))),
        }
      : {};
    await promoteAppTokens(hubDir);
    // Safe side by side: the token store takes a file lock.
    const minting = [mintHubToken(hubDir), mintHubToken(hubDir, CONSOLE_TOKEN_FILE, "console")];
    await Promise.allSettled(minting);
    const [pairCode, consoleCode] = await Promise.all(minting);
    await startHubd();
    hubToken = await redeemOrRepair(sup.urls.hubd, pairCode, HUB_TOKEN_FILE, "wolf");
    sup.consoleToken = await redeemOrRepair(sup.urls.hubd, consoleCode, CONSOLE_TOKEN_FILE, "console");
    await ensureWorkerHub(sup.urls.hubd);
    await setUpWorkAccess();
    // Minted while workerd boots: the window asks right after start. A failure is retried then.
    const early = { code: newWindowCode(), at: Date.now() };
    early.code.catch(() => {});
    windowCode = early;
    setTimeout(() => {
      if (windowCode === early) windowCode = null;
    }, WINDOW_CODE_FRESH_MS).unref();
    await startWorkerd();
    wolfUp = true;
    changed();
    startPoll();
  }

  /**
   * The wolf's task tools: the default domain (named after the wolf), a work token on this hubd and WORK_* in the wolf's .env. Idempotent; a stored
   * token hubd still accepts is reused. A failure is logged (never the token) and the wolf starts without work items rather than not at all.
   */
  async function setUpWorkAccess() {
    const mintToken = async () => {
      const r = await hubdCli(["pair", "--kind", "console", "--label", "wolf-work", "--data-dir", hubDir]);
      const m = /pairing code: (\S+)/.exec(`${r.stdout}`);
      if (!m) throw new Error("could not mint a work token");
      const res = await fetch(`${sup.urls.hubd}/v1/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: m[1], label: "wolf-work" }),
      });
      if (!res.ok) throw new Error(`hubd refused the work token's pairing code (${res.status})`);
      return (await res.json()).token;
    };
    try {
      const w = await ensureWorkAccess({ wolfDir: sup.wolfDir, wolfId: wolfName, hubUrl: sup.urls.hubd, hubToken, mintToken, log });
      workEnv = { WORK_ENDPOINT: w.endpoint, WORK_TOKEN: w.token };
      secrets = [...secrets, w.token];
    } catch (e) {
      workEnv = {};
      if (!stopping) log(`work items are not set up: ${redact(String(e.message))}`);
    }
  }

  /** Launch hubd on `sup.ports.hubd` with the Anthropic key as keys.env holds it now (its curator calls Haiku with it), and wait until it is healthy. */
  async function startHubd() {
    secrets = readSecrets();
    const secret = readKey(path.join(stateDir, KEY_FILE), ANTHROPIC_ENV);
    hubHadKey = !!secret;
    hubKey = secret;
    try {
      keysMtime = fs.statSync(path.join(stateDir, KEY_FILE)).mtimeMs;
    } catch {
      keysMtime = 0;
    }
    if (!secret) log("no API key yet: KB curation is skipped until a key is added in Pack → Keys (hubd then restarts by itself).");
    const hubPort = sup.ports.hubd;
    const hub = launch(
      "hubd",
      "hubd.mjs",
      [
        "serve",
        "--data-dir",
        hubDir,
        "--port",
        String(hubPort),
        "--host",
        "127.0.0.1",
        "--seed-domains",
        path.join(stateDir, "seed", "domains.yaml"),
        "--seed-wolf",
        path.join(sup.wolfDir, "wolf.yaml"),
      ],
      base({
        ...(opts.staticDir ? { HUBD_STATIC_DIR: opts.staticDir } : {}), // hubd hosts the static console at / (the app's window loads it)
        HUBD_CURATOR: curatorOn ? "1" : "0",
        HUBD_CURATOR_POLL_MS: "0",
        HUBD_CURATOR_WINDOW_MAX: String(opts.curateWindowMax ?? DEFAULT_WINDOW_MAX),
        HUBD_CURATOR_MODELS: path.join(sup.wolfDir, "models.curator.json"),
        ...embedEnv,
        // The curator calls the model provider (Haiku) with the user's key; proxy settings so a user behind one can reach it.
        ...(secret ? { ANTHROPIC_API_KEY: secret } : {}),
        ...proxyEnv(),
        ...(opts.modelBaseUrl ? { ANTHROPIC_BASE_URL: opts.modelBaseUrl } : {}),
      }),
      undefined,
      `hubd listening on ${sup.urls.hubd} `,
    );
    await until(healthy(sup.urls.hubd, hub), "hubd", hub);
    return hub;
  }

  /** Launch workerd (it supervises wolfd) on `sup.ports.workerd` with the key and hub token as they are now. */
  async function startWorkerd() {
    const wolfHubToken = hubToken;
    // workerd supervises wolfd through the shim; it reads keys.env and hands the Anthropic key to api-transport wolves itself.
    const shim = ensureShim(stateDir);
    const workerdPort = sup.ports.workerd;
    const env = base({
      WOLFPACK_SINGLE_MAC: "1", // the app's wolf: the no-key message names Settings → Data and support (harness engine/events.ts)
      WOLFPACK_APP_NODE: nodeBin,
      WOLFPACK_APP_WOLFD: path.join(runtimeDir, "wolfd", "wolfd.mjs"),
      WOLFPACK_MODELS_FILE: path.join(sup.wolfDir, "models.json"),
      WOLFPACK_PLUGINS_DIR: path.join(stateDir, "plugins"), // wolfd loads the wolf.yaml `plugins:` from here
      KB_BASE: path.join(stateDir, "kb", "base"),
      KB_OPS: path.join(stateDir, "kb", "ops"),
      WORKERD_KEY_FILE: path.join(stateDir, KEY_FILE),
      WOLFPACK_MACHINE: machineId(), // this Mac's name in its own pack; the app stays out of ~/.wolfpack
      WOLFPACK_SUBSCRIPTION_FILE: path.join(stateDir, "release-channel.json"),
      // The wolf keeps its KB through the app's own hubd on loopback: it mirrors the KB from it and feeds its contributions to it.
      WOLFPACK_HUB_KB: "1",
      WOLFPACK_HUB_URL: sup.urls.hubd,
      WOLFPACK_HUB_TOKEN: wolfHubToken,
      ...workEnv,
      ...embedEnv,
      // Proxy settings go to workerd (and so its wolfd) and to hubd (its curator calls the model provider), so a user behind a proxy can reach it.
      ...proxyEnv(),
      ...(opts.modelBaseUrl ? { WOLFPACK_ANTHROPIC_BASE_URL: opts.modelBaseUrl } : {}),
    });
    const wd = launch(
      "workerd",
      "workerd.mjs",
      ["--wolves", wolvesDir, "--port", String(workerdPort), "--host", "127.0.0.1", "--wolfd", shim.command],
      env,
      shim.dir,
      `workerd: serving ${sup.urls.workerd} `,
    );
    await until(healthy(sup.urls.workerd, wd), "workerd", wd);
    await until(
      async () => ((await (await fetch(`${sup.urls.workerd}/v1/wolves`)).json()).wolves ?? []).some((w) => w.status === "online"),
      "the default wolf did not come online",
      wd,
    );
  }

  /**
   * Restart the wolf ("wolfd") so it picks up a changed keys.env: workerd owns wolfd and hands it its own env, so workerd is
   * relaunched (same port, hubd untouched; a new port if the old one is taken, which throws PORT_MOVED) with the key read afresh. Anything else is refused.
   */
  let restarting = null;
  sup.restart = (name) => {
    if (name !== "wolfd" && name !== "hubd") return Promise.reject(new Error(`cannot restart ${name}`));
    // One at a time, in order: each call waits for the one before it, then reads keys.env fresh and reports its own result.
    const run = (restarting ?? Promise.resolve()).catch(() => {}).then(name === "hubd" ? restartHub : restartWolf);
    restarting = run;
    if (name === "hubd") hubPending++;
    const clear = () => {
      if (name === "hubd") hubPending--;
      if (restarting === run) restarting = null;
    };
    run.then(clear, clear);
    return run;
  };

  /**
   * Relaunch hubd on its own port with the key read afresh from keys.env. The hub token and data are on disk, so nothing is re-paired.
   * Refuses when hubd's port is taken meanwhile (workerd and the console hold its URL), leaving hubd down for the caller to report.
   */
  async function restartHub() {
    if (stopping || (!children.has("hubd") && !children.has("workerd"))) throw new Error("the app is not running"); // hubd itself may be down after an earlier failed restart: then this just starts it
    const old = children.get("hubd");
    const pid = old?.pid ?? 0;
    {
      old?.kill("SIGTERM");
      const wait = async (ms) => {
        const end = Date.now() + ms;
        while (Date.now() < end && pid && alive(pid)) await new Promise((r) => setTimeout(r, 50));
      };
      await wait(opts.termGraceMs ?? 8000);
      if (alive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone */
        }
        await wait(3000); // the old process must be gone before the new one binds the port and before a health check can answer
      }
      if (stopping) throw stoppedError();
      let failure;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await startHubd();
          return;
        } catch (e) {
          if (stopping) throw stoppedError();
          failure = e;
          const left = children.get("hubd");
          if (left && left.pid !== pid)
            try {
              process.kill(left.pid, "SIGKILL");
            } catch {
              /* gone */
            }
          if (left) children.delete("hubd");
          log(`hubd restart attempt ${attempt} failed: ${String(e.message).split("\n")[0]}`);
        }
      }
      throw failure;
    }
  }

  async function restartWolf() {
    if (stopping || (!children.has("hubd") && !children.has("workerd"))) throw new Error("the app is not running"); // hubd may be down (a failed restart): the wolf still takes the new key
    wolfUp = false;
    changed();
    const wd = children.get("workerd");
    const pids = new Set([...(wd ? [wd.pid] : []), ...wolfdPids()]);
    wd?.kill("SIGTERM");
    const end = Date.now() + 8000;
    while (Date.now() < end && [...pids].some(alive)) await new Promise((r) => setTimeout(r, 100));
    for (const p of pids)
      if (alive(p))
        try {
          process.kill(p, "SIGKILL");
        } catch {
          /* gone */
        }
    secrets = readSecrets();
    const prev = sup.ports.workerd;
    let port = await reuseOrFreePort(prev, pickFree);
    for (let attempt = 1; ; attempt++) {
      sup.ports = { ...sup.ports, workerd: port };
      sup.urls = { ...sup.urls, workerd: `http://127.0.0.1:${port}` };
      try {
        await startWorkerd();
        break;
      } catch (e) {
        // never leave a half-started workerd, or the wolfd it spawned, behind
        const left = new Set([...(children.get("workerd") ? [children.get("workerd").pid] : []), ...wolfdPids()]);
        for (const p of left)
          try {
            process.kill(p, "SIGKILL");
          } catch {
            /* gone */
          }
        if (stopping || !e.bind || attempt >= MAX_BIND_ATTEMPTS) throw e;
        log(`restart failed (${e.message.split("\n")[0]}); retrying workerd on a new port`);
        do port = await pickFree();
        while (port === sup.ports.hubd); // a new port, and never hubd's
      }
    }
    wolfUp = true;
    changed();
    if (port !== prev) {
      log(`workerd moved from port ${prev} to ${port} on restart; the console still points at the old one`);
      const e = new Error("Restart the app to finish.");
      e.code = "PORT_MOVED";
      throw e;
    }
  }

  // Slow, unref'd check that the wolf is still online (workerd restarts a dead wolfd by itself); the menu reads the cached value.
  let poll = null;
  function startPoll() {
    if (poll) return;
    poll = setInterval(async () => {
      watchKeys();
      let up;
      try {
        up = ((await (await fetch(`${sup.urls.workerd}/v1/wolves`, { signal: AbortSignal.timeout(5000) })).json()).wolves ?? []).some(
          (w) => w.status === "online",
        );
      } catch {
        up = false;
      }
      if (stopping) return;
      wolfUp = up;
      changed();
    }, opts.pollMs ?? 30_000);
    poll.unref?.();
  }

  /** A key saved in Pack → Keys: when keys.env changed and its Anthropic value differs from hubd's, restart hubd (not the wolf: workerd does that itself). */
  function watchKeys() {
    if (stopping || hubPending || !children.has("hubd")) return;
    let m;
    try {
      m = fs.statSync(path.join(stateDir, KEY_FILE)).mtimeMs;
    } catch {
      return;
    }
    if (m === keysMtime) return;
    keysMtime = m;
    if (readKey(path.join(stateDir, KEY_FILE), ANTHROPIC_ENV) === hubKey) return;
    log("keys.env changed: restarting hubd with the new key");
    sup.restart("hubd").catch((e) => log(`hubd restart after a key change failed: ${String(e?.message ?? e).split("\n")[0]}`));
  }

  /** A fresh single-use owner pairing code for the app window's browser session (the static console pairs at #/pair?code=…). */
  sup.mintWindowCode = () => {
    const ready = windowCode;
    windowCode = null;
    return ready && Date.now() - ready.at < WINDOW_CODE_FRESH_MS ? ready.code.catch(newWindowCode) : newWindowCode();
  };
  async function newWindowCode() {
    const r = await hubdCli(["pair", "--kind", "console", "--owner", "--label", "app window", "--data-dir", hubDir]);
    const m = /pairing code: (\S+)/.exec(`${r.stdout}`);
    if (!m) throw new Error(`could not mint a pairing code for the window: ${redact(String(r.stderr || r.stdout).split("\n")[0])}`);
    return m[1];
  }

  sup.start = async () => {
    stopping = false;
    windowCode = null;
    windowRunning = false;
    const keyFile = setup();
    for (let attempt = 1; ; attempt++) {
      try {
        await bringUp(keyFile);
        if (stopping) throw stoppedError();
        return;
      } catch (e) {
        await killAll();
        if (stopping) throw stoppedError();
        // A port taken between pick and bind: one more try on new ports. Any other failure is final.
        if (attempt >= MAX_BIND_ATTEMPTS || !e.bind) throw e;
        log(`start failed (${e.message.split("\n")[0]}); retrying on new ports`);
        sup.ports = {}; // the old picks may be the taken ones: pick both afresh (nothing has used them yet)
      }
    }
  };

  /** SIGTERM every child (workerd first: it stops its wolfd), wait up to graceMs, SIGKILL what is left, including wolfd grandchildren. */
  sup.stop = async (graceMs = 18_000) => {
    stopping = true;
    wolfUp = false;
    if (poll) clearInterval(poll);
    poll = null;
    endCurate("hubd stopped");
    changed();
    await killAll(graceMs);
  };

  /** Synchronous best-effort SIGTERM of every child and wolfd (logout/shutdown: no time to wait). Does not wait or SIGKILL. */
  sup.killAllSync = () => {
    stopping = true;
    // Not the CLI calls: one killed holding tokens.json.lock leaves an immediate relaunch "busy".
    for (const pid of sup.allPids().filter((p) => !cliCalls.has(p)))
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
  };

  /** cb(running) fires when the running state flips (wolf up, child exit, stop). Returns an unsubscribe. */
  sup.onChange = (cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  };

  async function killAll(graceMs = 18_000) {
    const kids = [...children.values()];
    const pids = new Set([...kids.map((c) => c.pid), ...wolfdPids(), ...cliCalls]); // CLI calls get no SIGTERM, so one holding the token lock can finish
    for (const c of kids) c.kill("SIGTERM");
    const end = Date.now() + graceMs;
    while (Date.now() < end && [...pids].some(alive)) await new Promise((r) => setTimeout(r, 100));
    // A wolfd workerd respawned while stopping is only visible now.
    for (const p of wolfdPids()) pids.add(p);
    for (const pid of pids)
      if (alive(pid))
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone */
        }
  }

  /** wolfd processes under our workerd (children of the workerd child). */
  function wolfdPids() {
    const w = children.get("workerd");
    if (!w) return [];
    try {
      return execFileSync("pgrep", ["-P", String(w.pid)], { encoding: "utf8" })
        .split("\n")
        .map(Number)
        .filter((n) => n > 0);
    } catch {
      return [];
    }
  }
  /** True while hubd, workerd and the wolf are all up. Cheap: reads cached state only. */
  sup.status = () => ({ running: !stopping && wolfUp && children.has("hubd") && children.has("workerd") });
  /**
   * One bounded curation window in hubd (SIGUSR2; hubd runs up to HUBD_CURATOR_WINDOW_MAX ticks, one contribution each).
   * Resolves with hubd's "curator window done" line, or {skipped} with the reason. The caller (main.cjs) owns the gate.
   */
  sup.curate = () =>
    new Promise((resolve) => {
      const hub = children.get("hubd");
      if (!hub || stopping) return resolve({ skipped: "hubd is not running" });
      if (hubPending) return resolve({ skipped: "hubd is restarting" });
      if (!curatorOn) return resolve({ skipped: "no embedding model" });
      if (!hubHadKey) return resolve({ skipped: "no API key" });
      if (windowRunning) return resolve({ skipped: "a window is already running" });
      windowRunning = true;
      const done = (v) => {
        clearTimeout(timer);
        hub.lineWaiters.delete(onLine);
        curateWaiters.delete(done);
        windowRunning = false;
        resolve(v);
      };
      const onLine = (l) => {
        // Accepted: a stale "window done" line arriving after a 20-minute timeout could resolve a later curate() early.
        if (l.includes("curator window done")) done({ line: l.slice(l.indexOf("curator window done")) });
        else if (l.includes("curator window skipped: busy")) done({ skipped: "busy" });
      };
      const timer = setTimeout(() => done({ skipped: "window timed out" }), opts.curateTimeoutMs ?? WINDOW_TIMEOUT_MS);
      timer.unref();
      curateWaiters.add(done);
      hub.lineWaiters.add(onLine);
      hub.kill("SIGUSR2");
    });
  sup.allPids = () => [...children.values()].map((c) => c.pid).concat(wolfdPids(), ...cliCalls);
  return sup;
}

module.exports = { createSupervisor };
