import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fetchWorkSources } from "./work-read.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

const serve = async (status: number, body: unknown): Promise<string> => {
  server = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer tok") return void res.writeHead(401).end();
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe("fetchWorkSources", () => {
  it("maps the hub list items for the graph builder", async () => {
    const url = await serve(200, {
      items: [{ id: "a", domain: "d", title: "T", kind: "task", stage: "plan", partOf: "p", dependsOn: ["x"], assignee: "me", updated: "u" }],
    });
    expect(await fetchWorkSources(url, "tok", ["d"])).toEqual([
      { id: "a", domain: "d", title: "T", kind: "task", stage: "plan", partOf: "p", dependsOn: ["x"], assignee: "me", updated: "u" },
    ]);
  });
  it("is undefined (so the graph falls back to the work files) when unconfigured, refused or unreachable", async () => {
    expect(await fetchWorkSources(undefined, "tok", ["d"])).toBeUndefined();
    expect(await fetchWorkSources("http://127.0.0.1:1", undefined, ["d"])).toBeUndefined();
    expect(await fetchWorkSources("http://127.0.0.1:1", "tok", ["d"])).toBeUndefined();
    const url = await serve(200, { items: [] });
    expect(await fetchWorkSources(url, "wrong", ["d"])).toBeUndefined();
  });
});

describe("fetchWorkSources scoping", () => {
  const recorder = async (): Promise<{ url: string; paths: string[] }> => {
    const paths: string[] = [];
    server = createServer((req, res) => {
      paths.push(req.url ?? "");
      const d = new URL(req.url!, "http://x").searchParams.get("workspace");
      if (d === "bad") return void res.writeHead(500).end();
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ items: d ? [{ id: `w-${d}`, domain: d, title: "T", kind: "task", stage: "plan", dependsOn: [] }] : [] }));
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths };
  };
  it("asks for one domain, or one request per domain merged, never the whole list; any failure is undefined", async () => {
    const { url, paths } = await recorder();
    expect(await fetchWorkSources(url, "tok", ["a"])).toEqual([{ id: "w-a", domain: "a", title: "T", kind: "task", stage: "plan", dependsOn: [] }]);
    expect(paths).toEqual(["/v1/work?workspace=a&fields=summary&archived=1"]);
    paths.length = 0;
    expect(await fetchWorkSources(url, "tok", ["a", "b"])).toEqual([
      { id: "w-a", domain: "a", title: "T", kind: "task", stage: "plan", dependsOn: [] },
      { id: "w-b", domain: "b", title: "T", kind: "task", stage: "plan", dependsOn: [] },
    ]);
    expect([...paths].sort()).toEqual(["/v1/work?workspace=a&fields=summary&archived=1", "/v1/work?workspace=b&fields=summary&archived=1"]);
    expect(await fetchWorkSources(url, "tok", ["a", "bad"])).toBeUndefined();
  });
});
