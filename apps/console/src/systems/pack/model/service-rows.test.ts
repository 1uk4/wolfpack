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
