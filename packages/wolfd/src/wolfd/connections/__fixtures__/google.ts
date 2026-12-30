import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GatewayError } from "@wolfpack/gateway";

export const GOOGLE_ISSUER = "https://accounts.google.com";
export const googleUrl = (gmail = "draft", calendar = "move") => `https://www.googleapis.com/?gmail=${gmail}&calendar=${calendar}`;

export function storedSignIn(den: string, id: string, options: { url: string; origin: string; issuer?: string; accessToken: string }): void {
  const dir = join(den, "connections");
  mkdirSync(join(dir, "tokens"), { recursive: true, mode: 0o700 });
  const write = (path: string, value: unknown) => writeFileSync(join(dir, path), JSON.stringify(value), { mode: 0o600 });
  write("marks.json", {});
  write(`${id}.json`, { id, auth: "oauth", changeId: `ch-${id}`, attemptId: `ch-${id}`, url: options.url });
  write(`tokens/${id}.json`, {
    session: {
      issuer: options.issuer ?? GOOGLE_ISSUER,
      tokenEndpoint: `${options.origin}/token`,
      revocationEndpoint: `${options.origin}/revoke`,
      client: { id: "example-client", secret: "example-client-secret", authMethod: "client_secret_post" },
      approvedPrivateOrigin: options.origin,
    },
    tokens: { accessToken: options.accessToken, refreshToken: "stored-refresh-token", scopes: ["stored-scope"] },
    savedAtMs: Date.now(),
  });
}

export const TOKEN = "example-google-access-token";

type Json = Record<string, unknown>;

interface Asked {
  method: string;
  url: URL;
  token: string;
  body: Json | undefined;
}

export function fakeGoogleApi() {
  let version = 1;
  const event = {
    id: "ev1",
    etag: '"1"',
    status: "confirmed",
    eventType: "default",
    organizer: { email: "owner@example.com", self: true },
    summary: "Sync",
    start: { dateTime: "2027-01-05T10:00:00Z" },
    end: { dateTime: "2027-01-05T11:00:00Z" },
  };
  const api = {
    requests: [] as Asked[],
    events: new Map<string, Json>([[event.id, event]]),
    drafts: new Map<string, Json>(),
    /** The next write reaches the service and its answer is lost. */
    loseWrite: false,
    writes: () => api.requests.filter((r) => r.method !== "GET"),
    putEvent(changes: Json & { id: string }): Json {
      const stored = { ...event, ...changes, etag: `"${++version}"` };
      api.events.set(changes.id, stored);
      return stored;
    },
    async requester(request: { method: string; url: string | URL; headers?: Readonly<Record<string, string>> | undefined; body?: string | undefined }) {
      const url = new URL(request.url);
      const token = request.headers?.["Authorization"]?.replace("Bearer ", "") ?? "";
      const body = request.body === undefined ? undefined : (JSON.parse(request.body) as Json);
      api.requests.push({ method: request.method, url, token, body });
      const answer = (status: number, value: object) => ({ status, headers: new Headers(), body: JSON.stringify(value) });
      const error = (status: number, message: string) => answer(status, { error: { message } });
      if (token !== TOKEN) return error(401, "bad token");
      const [, kind, id] = /\/(events|drafts)(?:\/([^/]+))?$/.exec(url.pathname) ?? [];
      const held = kind === "drafts" ? api.drafts : api.events;
      const found = id === undefined ? undefined : held.get(id);
      if (request.method === "GET") {
        if (id === undefined) return answer(200, { items: [...held.values()] });
        return found ? answer(200, found) : error(404, "not found");
      }
      if (id !== undefined && !found) return error(404, "not found");
      const match = request.headers?.["If-Match"];
      if (match !== undefined && match !== found?.["etag"]) return error(412, "precondition failed");
      const stored = api.putEvent({ ...found, ...body, id: id ?? String(body?.["id"]) });
      if (api.loseWrite) {
        api.loseWrite = false;
        throw new GatewayError("unreachable", "connection lost", true);
      }
      return answer(200, stored);
    },
  };
  return api;
}
