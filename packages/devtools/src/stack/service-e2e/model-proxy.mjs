import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline, Transform } from "node:stream";

const MESSAGES = "/v1/messages";
const TARGETS = [MESSAGES, `${MESSAGES}?beta=true`];
const SENT_ON = /^(accept|content-type|user-agent|x-app|anthropic-[\w-]+|x-stainless-[\w-]+)$/;
const HANDED_BACK = /^(content-type|request-id|retry-after|x-should-retry|anthropic-[\w-]+)$/;

const only = (headers, names, secret) => Object.fromEntries(Object.entries(headers).filter(([k, v]) => names.test(k) && !String(v).includes(secret)));

function withhold(secret) {
  let held = Buffer.alloc(0);
  return new Transform({
    transform(chunk, _, done) {
      const all = Buffer.concat([held, chunk]);
      if (all.includes(secret)) return done(new Error("the answer holds the login"));
      const free = Math.max(all.length - secret.length + 1, 0);
      held = all.subarray(free);
      done(null, all.subarray(0, free));
    },
    flush: (done) => done(null, held),
  });
}

const LOGINS = [
  { variable: "ANTHROPIC_AUTH_TOKEN", placeholder: "stack-placeholder", header: (v) => ["authorization", `Bearer ${v}`] },
  { variable: "ANTHROPIC_OAUTH_TOKEN", placeholder: "sk-ant-oat01-stack-placeholder", header: (v) => ["authorization", `Bearer ${v}`] },
  { variable: "ANTHROPIC_API_KEY", placeholder: "stack-placeholder", header: (v) => ["x-api-key", v] },
];

export function modelLogin(env) {
  const login = LOGINS.find((l) => env[l.variable]);
  if (!login) throw new Error(`--real-model needs one of ${LOGINS.map((l) => l.variable).join(", ")} in the environment`);
  return { variable: login.variable, placeholder: login.placeholder, header: login.header(env[login.variable]) };
}

export function modelProxy(socket, { login, models, cap, countFile, log, upstream = "https://api.anthropic.com" }) {
  fs.writeFileSync(countFile, "0");
  const server = http.createServer(async (req, res) => {
    const refuse = (status, why) => {
      log(`model proxy: refused (${why})`);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: why } }));
    };
    if (req.method !== "POST" || !TARGETS.includes(req.url)) return refuse(403, "only model messages are forwarded");
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      return refuse(400, "the message was cut off");
    }
    let message, model, body;
    try {
      message = JSON.parse(Buffer.concat(chunks));
      model = message.model;
      body = Buffer.from(JSON.stringify(message));
    } catch {
      return refuse(400, "the message is not JSON or is nested too deeply");
    }
    if (!models.includes(model)) return refuse(400, "that model was not chosen for this stack");
    const used = Number(fs.readFileSync(countFile, "utf8"));
    if (!(used < cap)) return refuse(400, `the cap of ${cap} model messages for this stack is reached`);
    fs.writeFileSync(countFile, String(used + 1));
    log(`model proxy: message ${used + 1}/${cap} to ${model}`);
    const [name, value] = login.header;
    const secret = value.replace(/^Bearer /, "");
    const url = new URL(upstream);
    url.pathname = MESSAGES;
    url.search = req.url.slice(MESSAGES.length);
    const send = (url.protocol === "https:" ? https : http).request(
      url,
      { method: "POST", headers: { ...only(req.headers, SENT_ON, secret), [name]: value, "content-length": body.length } },
      (answer) => {
        const unreadable = answer.headers["content-encoding"];
        if (unreadable || (answer.statusCode >= 300 && answer.statusCode < 400)) {
          answer.resume();
          return refuse(502, "the model's answer was a redirect or compressed");
        }
        res.writeHead(answer.statusCode, only(answer.headers, HANDED_BACK, secret));
        pipeline(answer, withhold(secret), res, (e) => e && log(`model proxy: answer cut (${e.message})`));
      },
    );
    send.on("error", () => res.destroy());
    res.on("close", () => send.destroy());
    send.end(body);
  });
  return new Promise((done) => server.listen(socket, () => done({ close: () => (server.closeAllConnections(), server.close()) })));
}
