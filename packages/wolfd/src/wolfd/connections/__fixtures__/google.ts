import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const GOOGLE_ISSUER = "https://accounts.google.com";
export const googleUrl = (gmail = "draft", calendar = "move") => `https://www.googleapis.com/?gmail=${gmail}&calendar=${calendar}`;

/** A den holding signed-in connections, as an earlier sign-in left them. */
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
    tokens: { accessToken: options.accessToken, refreshToken: "stored-refresh-token" },
    savedAtMs: Date.now(),
  });
}

export const TOKEN = "example-google-access-token";

interface Asked {
  method: string;
  url: URL;
}

/** Google's REST API as far as these tests go: one event, which any other request lists. Only `TOKEN` is accepted. */
export function fakeGoogleApi() {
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
    async requester(request: { method: string; url: string | URL; headers?: Readonly<Record<string, string>> | undefined }) {
      const url = new URL(request.url);
      api.requests.push({ method: request.method, url });
      const answer = (status: number, body: object) => ({ status, headers: new Headers(), body: JSON.stringify(body) });
      if (request.headers?.["Authorization"] !== `Bearer ${TOKEN}`) return answer(401, { error: { message: "bad token" } });
      return answer(200, url.pathname.endsWith("/ev1") ? event : { items: [event] });
    },
  };
  return api;
}
