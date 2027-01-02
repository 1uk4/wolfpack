import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../../../dist/bin/wolfd.js", import.meta.url));

export type Reply =
  | { text: string; after?: Promise<unknown> }
  | { tool: string; input: unknown }
  | { tools: { tool: string; input: unknown }[]; say?: string }
  | { hang: true; say?: string };

export interface ModelCall {
  first: string;
  all: string;
  last: string;
  system: string;
}

function sse(res: http.ServerResponse, reply: Reply, n: number): void {
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: { id: `msg_${n}`, type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], usage: { input_tokens: 1, output_tokens: 1 } },
  });
  if ("hang" in reply) {
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply.say ?? "partial " } });
    return;
  }
  if ("text" in reply) {
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply.text } });
    send("content_block_stop", { index: 0 });
  } else {
    const said = "say" in reply && reply.say ? reply.say : "";
    if (said) {
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: said } });
      send("content_block_stop", { index: 0 });
    }
    for (const [at, use] of ("tools" in reply ? reply.tools : [reply]).entries()) {
      const index = said ? at + 1 : at;
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${n}_${index}`, name: use.tool, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(use.input) } });
      send("content_block_stop", { index });
    }
  }
  send("message_delta", { delta: { stop_reason: "text" in reply ? "end_turn" : "tool_use" }, usage: { output_tokens: 1 } });
  send("message_stop", {});
  res.end();
}

export async function until<T>(what: string, probe: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found) return found as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export interface Follower {
  texts(): string[];
  shown: string[][];
  pages: number[];
  older(): Promise<void>;
  stop(): void;
}

function follow(urlOf: () => string, id: string, query = ""): Follower {
  const control = new AbortController();
  const shown: string[][] = [];
  const pages: number[] = [];
  let messages: { id: string; role: string; text: string }[] = [];
  let live: { turnId: string; text: string } | undefined;
  let seen = 0;
  let cursor: string | undefined = query ? "dead:1" : undefined;
  const texts = () => [...messages.map((m) => m.text), ...(live?.text ? [live.text] : [])].map((t) => t.replaceAll("\n", ""));
  const fold = (e: any) => {
    if (e.type === "snapshot") {
      const tail = e.thread.messages.at(-1);
      const started = e.thread.turnStartedAt;
      const ofTurn = tail?.role === "assistant" && (tail.tools?.length || (started && Date.parse(tail.at) >= Date.parse(started)));
      const page = e.inFlight && e.thread.busy && ofTurn ? e.thread.messages.slice(0, -1) : e.thread.messages;
      const at = messages.findIndex((m) => m.id === page[0]?.id);
      pages.push(e.thread.messages.length);
      messages = e.thread.hasMore && at > 0 ? [...messages.slice(0, at), ...page] : page;
      live = e.inFlight && { turnId: e.inFlight.turnId, text: e.inFlight.text };
      seen = e.upToId;
    } else if (e.id > seen) {
      seen = e.id;
      if (e.type === "turn-start") live = { turnId: e.turnId, text: "" };
      else if (e.type === "text-delta" && live?.turnId === e.turnId) live!.text += e.text;
      else if (e.type === "message" && !messages.some((m) => m.id === e.message.id)) messages = [...messages, e.message];
      else if (e.type === "turn-end") {
        if (live?.text) messages = [...messages, { id: `live-${live.turnId}`, role: "assistant", text: live.text }];
        live = undefined;
      }
    } else return;
    shown.push(texts());
  };
  void (async () => {
    while (!control.signal.aborted) {
      try {
        const res = await fetch(`${urlOf()}/v1/threads/${encodeURIComponent(id)}/stream${query}`, {
          signal: control.signal,
          headers: cursor ? { "last-event-id": cursor } : {},
        });
        let buffered = "";
        for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
          const frames = (buffered + chunk).split("\n\n");
          buffered = frames.pop()!;
          for (const frame of frames) {
            const data = /^data: (\{.*)$/m.exec(frame)?.[1];
            if (!data) continue;
            cursor = /^id: (.+)$/m.exec(frame)?.[1] ?? cursor;
            fold(JSON.parse(data));
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 25));
    }
  })();
  const older = async () => {
    const res = await fetch(`${urlOf()}/v1/threads/${encodeURIComponent(id)}`);
    const all = ((await res.json()) as { messages: typeof messages }).messages;
    messages = [
      ...all.slice(
        0,
        all.findIndex((m) => m.id === messages[0]?.id),
      ),
      ...messages,
    ];
  };
  return { texts, shown, pages, older, stop: () => control.abort() };
}

export async function restartRig(script: (call: ModelCall, restarted: boolean) => Reply, yaml = "", bin = BIN, extraEnv: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "wolfd-restart-"));
  const work = join(root, "work");
  mkdirSync(work);
  const calls: (ModelCall & { restarted: boolean })[] = [];
  const workPosts: { path: string; body: unknown }[] = [];
  const hub: { holdsResults: boolean; down: boolean; rules?: string } = { holdsResults: false, down: false };
  let restarted = false;
  let n = 0;

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const path = req.url!.split("?")[0]!;
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (path === "/v1/messages") {
      const body = JSON.parse(raw) as { messages: unknown[]; tools?: unknown[]; system?: unknown };
      if (!JSON.stringify(body.tools ?? []).includes('"bash"')) return sse(res, { text: "ok" }, ++n);
      const call = {
        first: JSON.stringify(body.messages[0]),
        all: JSON.stringify(body.messages),
        last: JSON.stringify(body.messages.at(-1)),
        system: JSON.stringify(body.system ?? ""),
      };
      calls.push({ ...call, restarted });
      const reply = script(call, restarted);
      if ("after" in reply) await reply.after;
      return sse(res, reply, ++n);
    }
    if (req.method === "POST" && path.startsWith("/v1/work/")) {
      workPosts.push({ path, body: raw ? JSON.parse(raw) : undefined });
      if (hub.holdsResults) return;
      return json(200, { ok: true });
    }
    if (hub.rules && path.startsWith("/v1/workspaces/")) {
      if (hub.down || !path.endsWith("/instructions")) return json(503, { error: { code: "unavailable", message: "down" } });
      const at = new Date(0).toISOString();
      const doc = { name: "rules", revision: 1, deleted: false, text: hub.rules, bytes: hub.rules.length, updatedAt: at, updatedBy: "test" };
      return json(200, { instructions: null, standards: [doc] });
    }
    const item = /^\/v1\/work\/(work-demo-loop[12])$/.exec(path)?.[1];
    if (item)
      return json(200, { item: { id: item, title: "Loop", kind: "task", stage: "ready", domain: "demo", durationMinutes: 5 }, body: "## Prompt\n\nLOOPJOB\n" });
    json(404, { error: { code: "not_found", message: "no" } });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const tier = { model: "claude-haiku-5-5", modelSource: "default", provider: "anthropic", piModel: "anthropic/claude-haiku-5-5" };
  writeFileSync(
    join(root, "models.json"),
    JSON.stringify({
      location: "local",
      transport: "api",
      transportSource: "default",
      tiers: { main: tier, smart: tier, fast: tier },
      steps: {},
      warnings: [],
    }),
  );
  writeFileSync(join(root, "wolf.yaml"), `name: w1\ncwd: ${work}\n${yaml}`);

  let child: ChildProcess | undefined;
  let exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  let out = "";
  let url = "";

  async function start(): Promise<void> {
    out = "";
    const proc = spawn(process.execPath, [bin, "--config", join(root, "wolf.yaml"), "--port", "0"], {
      env: {
        HOME: root,
        PATH: "/usr/bin:/bin",
        WOLFPACK_MODELS_FILE: join(root, "models.json"),
        WOLFPACK_ANTHROPIC_BASE_URL: origin,
        ANTHROPIC_API_KEY: "test-only",
        WOLFPACK_SUBAGENT_SLOTS: join(root, "slots"),
        WORK_ENDPOINT: origin,
        WORK_TOKEN: "t",
        ...(extraEnv.WOLFPACK_HUB_TOKEN ? { WOLFPACK_HUB_URL: origin } : {}),
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    proc.stdout!.on("data", (d) => (out += d));
    proc.stderr!.on("data", (d) => (out += d));
    exited = new Promise((resolve) => proc.once("close", (code, signal) => resolve({ code, signal })));
    url = await until("wolfd to serve", () => {
      if (proc.exitCode !== null) throw new Error(`wolfd exited ${proc.exitCode}:\n${out}`);
      return /serving (http:\S+)/.exec(out)?.[1];
    });
  }

  async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${url}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const value = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(value)}`);
    return value as T;
  }

  const marker = join(work, "marker");
  const pidFile = join(work, "pid");
  const release = join(work, "release");
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");

  const followers: Follower[] = [];
  await start();
  return {
    follow(id: string, query?: string) {
      const f = follow(() => url, id, query);
      followers.push(f);
      return f;
    },
    url: () => url,
    calls,
    workPosts,
    hub,
    api,
    root,
    cwd: work,
    command: "echo $$ >> pid; echo start >> marker; i=0; while [ ! -f release ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done; echo end >> marker",
    marks: () => read(marker).split("\n").filter(Boolean),
    commandPid: () => Number(read(pidFile).split("\n")[0]),
    pids: () => read(pidFile).split("\n").filter(Boolean).map(Number),
    child: async (id: string) => (await api("GET", `/v1/threads/${encodeURIComponent(id)}/children`)).items[0].id as string,
    async streamed(id: string, text: string) {
      const res = await fetch(`${url}/v1/threads/${encodeURIComponent(id)}/stream`, { signal: AbortSignal.timeout(20_000) });
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      for (let seen = ""; !seen.includes(text);) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`the stream of ${id} ended without ${text}`);
        seen += value;
      }
      await reader.cancel();
    },
    finishCommand: () => writeFileSync(release, ""),
    home: async () => (await api("POST", "/v1/threads", { kind: "home" })).id as string,
    thread: (id: string) => api("GET", `/v1/threads/${encodeURIComponent(id)}`),
    submit: (id: string, input: string, whenBusy = "reject") => api("POST", `/v1/threads/${encodeURIComponent(id)}/submit`, { input, whenBusy }),
    async restart(how: "clean" | "kill") {
      const began = Date.now();
      child!.kill(how === "clean" ? "SIGTERM" : "SIGKILL");
      const end = await exited;
      const ms = Date.now() - began;
      const commandLeft = !!read(pidFile) && alive(Number(read(pidFile).split("\n")[0]));
      restarted = true;
      await start();
      return { ...end, ms, commandLeft };
    },
    async close() {
      for (const f of followers) f.stop();
      writeFileSync(release, "");
      child?.kill("SIGKILL");
      await exited;
      for (const pid of read(pidFile).split("\n").filter(Boolean).map(Number)) {
        for (const target of [-pid, pid]) {
          try {
            process.kill(target, "SIGKILL");
          } catch {}
        }
      }
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export type RestartRig = Awaited<ReturnType<typeof restartRig>>;
