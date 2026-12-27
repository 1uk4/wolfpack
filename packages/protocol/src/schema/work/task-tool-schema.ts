/** The route schemas the task_* tools take their route-carried fields from, as JSON Schema property maps (one definition per field, no tool copy). */
import { z } from "zod";
import { findV1Route } from "../../v1/routes.js";

export type JsonSchemaProps = Record<string, Record<string, unknown>>;

function propsOf(schema: z.ZodType | undefined): JsonSchemaProps {
  if (!schema) throw new Error("task tool schema source missing from the route table");
  const json = z.toJSONSchema(schema, { io: "input" }) as { properties?: JsonSchemaProps; anyOf?: { properties?: JsonSchemaProps }[] };
  // POST /v1/work takes one item or an array of them: the single item's fields are the tool's
  return json.properties ?? json.anyOf?.find((b) => b.properties)?.properties ?? {};
}
const routeOf = (method: string, path: string) => findV1Route(method, path);

/** Property maps of the routes the tools call: create (POST /v1/work), one patch op, the list query, the item id param, the focus PUT body. */
export function taskToolSources(): {
  create: JsonSchemaProps;
  patchOp: JsonSchemaProps;
  record: JsonSchemaProps;
  workQuery: JsonSchemaProps;
  params: JsonSchemaProps;
  focusPut: JsonSchemaProps;
} {
  return {
    record: propsOf(routeOf("POST", "/v1/work/:id/record")?.body),
    create: propsOf(routeOf("POST", "/v1/work")?.body),
    patchOp: propsOf(routeOf("PATCH", "/v1/work/:id")?.body),
    workQuery: propsOf(routeOf("GET", "/v1/work")?.query),
    params: propsOf(routeOf("PUT", "/v1/work/:id/hold")?.params),
    focusPut: propsOf(routeOf("PUT", "/v1/threads/:id/focus")?.body),
  };
}
