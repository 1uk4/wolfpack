/** The task_* tools' route-carried arguments are the protocol route schemas (a protocol change shows up in the tools). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { taskToolSources } from "@wolfpack/protocol";
import createTasksExtension from "./unified-tasks.js";
import { ROUTE_FIELDS } from "./tool-schema.js";

const dens: string[] = [];
afterEach(() => {
  for (const d of dens.splice(0)) rmSync(d, { recursive: true, force: true });
});

const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
const withoutDescription = ({ description: _d, ...rest }: Record<string, unknown>) => rest;

describe("task_* tool parameters", () => {
  it("carry each route field as the protocol's JSON Schema (only the description is the tool's)", () => {
    const den = mkdtempSync(join(tmpdir(), "toolschema-"));
    dens.push(den);
    const ext = createTasksExtension(
      { kbRoots: { kbBase: join(den, "kb"), opsRoot: join(den, "ops"), denLocal: join(den, "kbl") } } as never,
      { wolfDen: den, wolfName: "howler", domains: ["demo"], wolfConfig: {} } as never,
    );
    const src = taskToolSources();
    const tools = Object.fromEntries(ext.tools!.map((t) => [t.name, plain(t.parameters).properties as Record<string, Record<string, unknown>>]));
    // the protocol's own shapes, as literals: a create's kind is the work-kind enum, a note is a plain string
    expect(src.create.kind!.enum).toEqual(expect.arrayContaining(["initiative", "feature", "task", "issue", "spike"]));
    expect(src.patchOp.note).toMatchObject({ type: "string" });
    // literal expectations for a few fields, so the check is not only the code echoing itself
    expect(tools.task_create!.kind!.enum).toEqual(expect.arrayContaining(["feature", "task"]));
    expect(tools.task_stage!.to).toMatchObject({ type: "string" }); // the route takes any string; the hub checks the stage name
    expect(tools.task_create!.partOf).toMatchObject({ type: ["string", "null"] });
    expect(tools.task_link!.rel).toMatchObject({ type: "string" });
    expect(tools.task_note!.text).toMatchObject({ type: "string", minLength: 1 }); // a record line's text (POST /v1/work/:id/record), not a patch op
    let checked = 0;
    for (const [tool, fields] of Object.entries(ROUTE_FIELDS)) {
      for (const [arg, [source, path]] of Object.entries(fields)) {
        const [head, ...rest] = path.split(".");
        let want: any = (src[source] as Record<string, any>)[head!];
        for (const k of rest) want = k === "[]" ? want.items : want.properties[k];
        const got = tools[tool]?.[arg];
        expect(got, `${tool}.${arg}`).toBeDefined();
        expect(withoutDescription(got!), `${tool}.${arg}`).toEqual(withoutDescription(plain(want)));
        expect(got!.description, `${tool}.${arg} keeps the tool's description`).toEqual(expect.any(String));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
