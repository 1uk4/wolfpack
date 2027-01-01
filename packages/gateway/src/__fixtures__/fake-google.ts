import { GatewayError } from "../errors.js";
import type { Requester, GuardedRequest, GuardedResponse } from "../guarded-fetch.js";

export const TOKEN = "ya29.fake-access-token-123";

type Json = Record<string, unknown>;

interface Recorded {
  method: GuardedRequest["method"];
  url: URL;
  headers: Record<string, string>;
  body: Json | undefined;
  signal: AbortSignal | undefined;
}

export interface FakeGoogle {
  http: Requester;
  requests: Recorded[];
  writes(): Recorded[];
  messages: Map<string, Json>;
  drafts: Map<string, Json>;
  events: Map<string, Json>;
  putEvent(event: Json): Json;
  failNext(method: GuardedRequest["method"], answer: { status: number; message?: string } | { lost: true; sent: boolean }, after?: () => void): void;
  beforeWrite: (() => void) | undefined;
}

export const b64 = (value: string) => Buffer.from(value).toString("base64url");

export function fakeGoogle(): FakeGoogle {
  let version = 0;
  const failures: { method: string; answer: { status: number; message?: string } | { lost: true; sent: boolean }; after?: (() => void) | undefined }[] = [];
  const respond = (status: number, value?: unknown): GuardedResponse => ({ status, headers: new Headers(), body: value === undefined ? "" : JSON.stringify(value) });
  const error = (status: number, message: string) => respond(status, { error: { code: status, message } });

  const fake: FakeGoogle = {
    requests: [],
    messages: new Map(),
    drafts: new Map(),
    events: new Map(),
    beforeWrite: undefined,
    writes: () => fake.requests.filter((r) => r.method !== "GET"),
    putEvent(event) {
      const stored = {
        status: "confirmed",
        eventType: "default",
        organizer: { email: "owner@example.com", self: true },
        ...event,
        etag: `"${++version}"`,
      };
      fake.events.set(String((stored as Json)["id"]), stored);
      return stored;
    },
    failNext: (method, answer, after) => void failures.push({ method, answer, after }),
    async http(request) {
      const url = new URL(request.url);
      const body = request.body === undefined ? undefined : (JSON.parse(request.body) as Json);
      fake.requests.push({ method: request.method, url, headers: request.headers ?? {}, body, signal: request.signal });
      const at = failures.findIndex((f) => f.method === request.method);
      if (at >= 0) {
        const [failure] = failures.splice(at, 1);
        failure!.after?.();
        const { answer } = failure!;
        if ("lost" in answer) throw new GatewayError("unreachable", `connection lost ${request.headers?.["Authorization"]}`, answer.sent);
        return error(answer.status, answer.message ?? "failed");
      }
      if (request.headers?.["Authorization"] !== `Bearer ${TOKEN}`) return error(401, "bad token");
      if (request.method !== "GET") fake.beforeWrite?.();
      const gmail = url.hostname === "gmail.googleapis.com" && /^\/gmail\/v1\/users\/me\/(messages|threads|drafts)(?:\/([^/]+))?$/.exec(url.pathname);
      if (gmail) return mail(request.method, gmail[1]!, gmail[2], body);
      const calendar = url.hostname === "www.googleapis.com" && /^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/]+))?$/.exec(url.pathname);
      if (calendar) return events(request, calendar[1], body);
      return error(404, "no such address");
    },
  };

  function mail(method: string, kind: string, id: string | undefined, body: Json | undefined): GuardedResponse {
    if (kind === "drafts") {
      if (method === "POST" && !id) {
        const draft = { id: `r-${++version}`, ...body };
        fake.drafts.set(draft.id, draft);
        return respond(200, draft);
      }
      if (method === "PUT" && id) {
        if (!fake.drafts.has(id)) return error(404, "no draft");
        fake.drafts.set(id, { ...body, id });
        return respond(200, fake.drafts.get(id));
      }
      if (method !== "GET") return error(404, "no such address");
      if (!id) return respond(200, { drafts: [...fake.drafts.keys()].map((key) => ({ id: key })) });
      return fake.drafts.has(id) ? respond(200, fake.drafts.get(id)) : error(404, "no draft");
    }
    if (method !== "GET") return error(404, "no such address");
    const all = [...fake.messages.values()];
    if (kind === "threads") return respond(200, { id, messages: all.filter((m) => m["threadId"] === id) });
    if (!id) return respond(200, { messages: all.map((m) => ({ id: m["id"], threadId: m["threadId"] })) });
    return fake.messages.has(id) ? respond(200, fake.messages.get(id)) : error(404, "no message");
  }

  function events({ method, headers }: GuardedRequest, id: string | undefined, body: Json | undefined): GuardedResponse {
    if (!id) {
      if (method === "GET") return respond(200, { items: [...fake.events.values()] });
      if (method !== "POST") return error(404, "no such address");
      if (fake.events.has(String(body!["id"]))) return error(409, "duplicate");
      return respond(200, fake.putEvent(body!));
    }
    const event = fake.events.get(id);
    if (!event) return error(404, "no event");
    if (method === "GET") return respond(200, event);
    if (headers?.["If-Match"] !== undefined && headers["If-Match"] !== event["etag"]) return error(412, "precondition failed");
    if (method === "DELETE") {
      fake.events.delete(id);
      return respond(204);
    }
    if (method === "PATCH") return respond(200, fake.putEvent({ ...event, ...body }));
    return error(404, "no such address");
  }

  return fake;
}
