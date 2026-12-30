import fs from "node:fs";
import http from "node:http";
import https from "node:https";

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
    const url = new URL(req.url, upstream);
    if (req.method !== "POST" || url.pathname !== "/v1/messages") return refuse(403, "only model messages are forwarded");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    let model;
    try {
      model = JSON.parse(body).model;
    } catch {
      return refuse(400, "the message is not JSON");
    }
    if (!models.includes(model)) return refuse(400, "that model was not chosen for this stack");
    const used = Number(fs.readFileSync(countFile, "utf8"));
    if (!(used < cap)) return refuse(400, `the cap of ${cap} model messages for this stack is reached`);
    fs.writeFileSync(countFile, String(used + 1));
    log(`model proxy: message ${used + 1}/${cap} to ${model}`);
    const { host, authorization, "x-api-key": apiKey, connection, "transfer-encoding": chunked, ...headers } = req.headers;
    const [name, value] = login.header;
    const send = (url.protocol === "https:" ? https : http).request(
      url,
      { method: "POST", headers: { ...headers, [name]: value, "content-length": body.length } },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    send.on("error", () => res.destroy());
    res.on("close", () => send.destroy());
    send.end(body);
  });
  return new Promise((done) => server.listen(socket, () => done({ close: () => (server.closeAllConnections(), server.close()) })));
}
