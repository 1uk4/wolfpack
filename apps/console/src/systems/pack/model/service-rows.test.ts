import { test } from "node:test";
import assert from "node:assert/strict";
import type { ConnectionTool, ToolStatus } from "@wolfpack/protocol";
import { expandServiceRows, type ServiceRow } from "./service-rows";

const row: ServiceRow = { id: "r", label: "Read things", reads: "Things.", tools: ["a-list", "b-list"] };
const tool = (name: string, status: ToolStatus, hash = `sha256:${name}-hash-000000`): ConnectionTool => ({
  name,
  status,
  mode: status === "off" ? "off" : "allow",
  ...(status === "unavailable" ? {} : { hash }),
});
const only = (tools: ConnectionTool[], r = row) => expandServiceRows([r], tools)[0]!;

test("allowing a row sends each member's current hash and never a tool in no row", () => {
  const out = only([tool("a-list", "off", "sha256:current-a-000000"), tool("b-list", "off"), tool("new-upstream-list", "off")]);
  assert.equal(out.state, "off");
  assert.deepEqual(out.allow, [
    { tool: "a-list", mode: "allow", hash: "sha256:current-a-000000" },
    { tool: "b-list", mode: "allow", hash: "sha256:b-list-hash-000000" },
  ]);
});

test("a member added to the data later leaves the row partly allowed", () => {
  const out = only([tool("a-list", "allowed"), tool("b-list", "off")]);
  assert.equal(out.state, "partly");
  assert.deepEqual(out.members, [
    { name: "a-list", status: "allowed" },
    { name: "b-list", status: "off" },
  ]);
});

test("a changed definition marks the row changed and is not allowed again with the rest", () => {
  const out = only([tool("a-list", "off"), tool("b-list", "changed")]);
  assert.equal(out.state, "changed");
  assert.deepEqual(
    out.allow.map((r) => r.tool),
    ["a-list"],
  );
  assert.deepEqual(
    out.needsReview.map((r) => r.tool),
    ["b-list"],
  );
});

test("a vanished name is unavailable, is not allowed, and can still be switched off", () => {
  const out = only([tool("a-list", "allowed"), tool("b-list", "unavailable")]);
  assert.equal(out.state, "allowed");
  assert.equal(out.members[1]?.status, "unavailable");
  assert.deepEqual(
    out.allow.map((r) => r.tool),
    ["a-list"],
  );
  assert.deepEqual(
    out.off.map((r) => r.tool),
    ["a-list", "b-list"],
  );
  assert.equal(only([]).state, "unavailable");
});

test("a blocked member stays blocked", () => {
  const out = only([tool("a-list", "off"), tool("b-list", "blocked")]);
  assert.deepEqual(
    out.allow.map((r) => r.tool),
    ["a-list"],
  );
  assert.equal(only([tool("a-list", "blocked"), tool("b-list", "blocked")]).state, "blocked");
});

test("asking first switches off every member it cannot ask about, so no old allow is left", () => {
  const many = { ...row, tools: ["ok", "blocked", "gone", "missing", "nohash", "changed"] };
  const out = only(
    [tool("ok", "off"), tool("blocked", "blocked"), tool("gone", "unavailable"), { name: "nohash", status: "off", mode: "allow" }, tool("changed", "changed")],
    many,
  );
  const off = ["blocked", "gone", "missing", "nohash"].map((name) => ({ tool: name, mode: "off" }));
  assert.deepEqual(out.ask, [{ tool: "ok", mode: "ask", hash: "sha256:ok-hash-000000" }, ...off, { tool: "changed", mode: "off" }]);
  assert.deepEqual(out.reviewAsk, [{ tool: "changed", mode: "ask", hash: "sha256:changed-hash-000000" }, ...off]);
});

test("asking first keeps the ask rule of a tool that is changed or blocked", () => {
  const out = only([
    { ...tool("a-list", "changed"), mode: "ask" },
    { ...tool("b-list", "blocked"), mode: "ask" },
  ]);
  assert.deepEqual([out.ask, out.wasAsk], [[], ["a-list"]]);
  assert.deepEqual(out.reviewAsk, [{ tool: "a-list", mode: "ask", hash: "sha256:a-list-hash-000000" }]);
});

test("asking first names the changed tools it switches off, not those that asked first before", () => {
  const out = only([tool("a-list", "off"), tool("b-list", "changed")]);
  assert.deepEqual(out.switchedOff, ["b-list"]);
  assert.deepEqual(only([tool("a-list", "off"), { ...tool("b-list", "changed"), mode: "ask" }]).switchedOff, []);
  assert.deepEqual(only([tool("a-list", "changed"), tool("b-list", "changed")]).switchedOff, []);
});
