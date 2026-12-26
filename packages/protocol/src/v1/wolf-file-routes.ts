/**
 * The route rows for a wolf's editable files: its prompts and its skills (work-wolfpack-1bFhZVj).
 * Split out of routes.ts, which spreads them back in; `r` and `machineErrs` are passed from there.
 */
import { DeleteSkillResponseSchema, ListSkillsResponseSchema, PutSkillBodySchema, SkillViewSchema } from "../schema/pack/skills.js";
import { ListPromptsResponseSchema, PromptViewSchema, PutPromptBodySchema } from "../schema/thread/prompts.js";
import type { V1ErrorCode } from "./errors.js";
import type { Def, V1HttpMethod, V1Route } from "./routes.js";

type RouteBuilder = (method: V1HttpMethod, path: string, d?: Def) => V1Route;

export const wolfFileRoutes = (r: RouteBuilder, machineErrs: V1ErrorCode[]): V1Route[] => [
  r("GET", "/v1/wolves/:name/prompts", { response: ListPromptsResponseSchema, extra: machineErrs }),
  r("PUT", "/v1/wolves/:name/prompts/:id", {
    body: PutPromptBodySchema,
    response: PromptViewSchema,
    extra: [...machineErrs, "precondition_failed"],
    note: 'A text whose `{{placeholders}}` do not match the prompt\'s contract is 400 `invalid_request` with `details: {kind: "placeholder", missing, unknown}`.',
  }),
  r("DELETE", "/v1/wolves/:name/prompts/:id", {
    response: PromptViewSchema,
    extra: [...machineErrs, "precondition_failed"],
    note: "Resets the prompt to its built-in text and answers the view. Header `If-Match` is the prompt's etag, as PUT.",
  }),
  r("GET", "/v1/wolves/:name/skills", { response: ListSkillsResponseSchema, extra: machineErrs }),
  r("GET", "/v1/wolves/:name/skills/:id", { response: SkillViewSchema, extra: [...machineErrs, "invalid_request"] }),
  r("PUT", "/v1/wolves/:name/skills/:id", {
    body: PutSkillBodySchema,
    response: SkillViewSchema,
    extra: [...machineErrs, "conflict", "precondition_failed", "too_large"],
    note: "Owner only. Create with `If-None-Match: *` (existing: 409); edit with `If-Match: <etag>` (stale: 412).",
  }),
  r("DELETE", "/v1/wolves/:name/skills/:id", {
    response: DeleteSkillResponseSchema,
    extra: [...machineErrs, "invalid_request", "precondition_failed"],
    note: "Owner only. Header `If-Match` is the skill's etag. Removes SKILL.md, and the folder only when empty.",
  }),
];
