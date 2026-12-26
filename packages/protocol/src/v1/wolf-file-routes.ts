/**
 * The route rows for a wolf's editable files: its prompts and its skills (work-wolfpack-1bFhZVj), and the pack-wide
 * skills every wolf gets (work-wolfpack-8enz1bf).
 * Split out of routes.ts, which spreads them back in; `r` and `machineErrs` are passed from there.
 */
import { z } from "zod";
import { DeleteSkillResponseSchema, ListSkillsResponseSchema, PutSkillBodySchema, SkillViewSchema } from "../schema/pack/skills.js";
import { ListPromptsResponseSchema, PromptViewSchema, PutPromptBodySchema } from "../schema/thread/prompts.js";
import {
  WorkspaceDocDeleteQuerySchema,
  WorkspaceDocPutBodySchema,
  WorkspaceDocPutResponseSchema,
  WorkspaceDocRevisionsSchema,
  WorkspaceDocSchema,
  PackSkillListSchema,
} from "./workspace.js";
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
  r("GET", "/v1/pack/skills", {
    query: z.object({ text: z.literal("1").optional() }).strict(),
    response: PackSkillListSchema,
    note: "The pack-wide skills; text only with ?text=1.",
  }),
  r("GET", "/v1/pack/skills/:id", { response: WorkspaceDocSchema, note: "One pack skill; 404 when never written." }),
  r("PUT", "/v1/pack/skills/:id", {
    body: WorkspaceDocPutBodySchema,
    response: WorkspaceDocPutResponseSchema,
    extra: ["conflict"],
    note: "Owner only. 409 `conflict` when `basedOnRevision` is stale.",
  }),
  r("DELETE", "/v1/pack/skills/:id", {
    query: WorkspaceDocDeleteQuerySchema,
    response: WorkspaceDocPutResponseSchema,
    extra: ["conflict"],
    note: "Owner only. Tombstones the skill.",
  }),
  r("GET", "/v1/pack/skills/:id/revisions", { response: WorkspaceDocRevisionsSchema, note: "Up to 20 revisions, newest first." }),
];
