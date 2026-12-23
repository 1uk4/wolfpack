/**
 * The task_* tools' route-carried arguments, taken from the protocol route schemas (zod 4 → JSON Schema in @wolfpack/protocol).
 * One definition per field: the tool keeps its argument name and its description (the signed default) and the protocol supplies
 * the type, enum and format. A field with no matching route field stays local in unified-tasks.ts (task_query kind/domain/depth/
 * current/open, task_move `to`, task_schedule scheduledFor/durationMinutes, task_done confirm/bindNext/ids, task_create bind/items,
 * task_link links/remove, task_graduate ids/named/reconcile, and every tool-only default-to-the-bound-item flag).
 * pi takes `parameters` as plain JSON Schema (typebox is JSON Schema), so a derived field is wrapped in `Type.Unsafe`.
 */
import { Type } from "@wolfpack/engine/extension";
import { taskToolSources, type JsonSchemaProps } from "@wolfpack/protocol";

type SourceName = keyof ReturnType<typeof taskToolSources>;

/** Where each derived field comes from: tool → argument → [source, property path]. The tool-schema test walks this table. */
export const ROUTE_FIELDS: Record<string, Record<string, [SourceName, string]>> = {
  task_bind: { id: ["focusPut", "itemId"] },
  task_claim: { id: ["params", "id"] },
  task_release: { id: ["params", "id"] },
  task_query: { id: ["params", "id"], stage: ["workQuery", "stage"] },
  task_create: {
    kind: ["create", "kind"],
    assignee: ["create", "assignee"],
    domain: ["create", "domain"],
    title: ["create", "title"],
    partOf: ["create", "partOf"],
    successCriteria: ["create", "successCriteria"],
    standing: ["create", "standing"],
  },
  task_note: { text: ["record", "lines.[].text"], id: ["params", "id"] },
  task_update: { body: ["patchOp", "body"], id: ["params", "id"] },
  task_stage: { to: ["patchOp", "stage"], id: ["params", "id"] },
  task_done: { id: ["params", "id"] },
  task_schedule: { id: ["params", "id"] },
  task_link: { rel: ["patchOp", "link.rel"], target: ["patchOp", "link.target"], id: ["params", "id"] },
  task_move: { id: ["params", "id"] },
  task_graduate: { id: ["params", "id"] },
};

let sources: ReturnType<typeof taskToolSources> | undefined;

/** The protocol's JSON Schema for one route field (`a.b` reaches a nested object's property, `a.[].b` an array item's). */
function routeFieldSchema(source: SourceName, path: string): Record<string, unknown> {
  sources ??= taskToolSources();
  const [head, ...rest] = path.split(".");
  let node: Record<string, unknown> | undefined = (sources[source] as JsonSchemaProps)[head!];
  for (const key of rest) node = key === "[]" ? (node?.items as Record<string, unknown> | undefined) : (node?.properties as JsonSchemaProps | undefined)?.[key]; // `[]`: an array's items
  if (!node) throw new Error(`protocol has no ${source}.${path} for a task tool`);
  return node;
}

/** A tool argument typed by the protocol, with the tool's own description. */
export function routeField(tool: string, arg: string, description: string) {
  const [source, path] =
    ROUTE_FIELDS[tool]?.[arg] ??
    (() => {
      throw new Error(`${tool}.${arg} is not a route field`);
    })();
  return Type.Unsafe<any>({ ...routeFieldSchema(source, path), description });
}
