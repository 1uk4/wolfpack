import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { CORE_SYSTEM_MAPS, PutWolfSettingsBodySchema, RevealBodySchema, type ErrorCode } from "@wolfpack/protocol";
import {
  PROMPTS,
  PROMPT_MAX_BYTES,
  PromptWriteError,
  hasOriginalIdentity,
  overridePath,
  promptDef,
  promptEtag,
  resetPromptOverride,
  resolvePrompt,
  writePromptOverride,
} from "@wolfpack/agents";
import { HttpError } from "../http-error.js";
import { MEMORY_PROMPT_CONTRACTS, readOnlyCatalog } from "@wolfpack/prompts";
import { SettingsError } from "../lifecycle/wolf-settings.js";
import type { RouteCtx, RouteDef } from "./router.js";

/** The prompt routes: this wolf's prompt registry. PUT/DELETE require `If-Match: <etag>` (missing: 400; stale: 409); only wolf-editable prompts are writable (403); text over the cap is 413. */
async function prompt(c: RouteCtx, id: string | undefined): Promise<void> {
  const { svc } = c;
  const home = svc.opts.wolfHome;
  if (!home) throw new HttpError("not_found", "this wolf has no home dir for prompt overrides");
  const view = (defId: string) => {
    const def = promptDef(defId)!;
    const ws = svc.opts.workspace;
    // A project file (`<workspace>/.pi/agents|standards/<name>.md`) outranks the wolf's edit: the page says so.
    const projectOverride = def.store === "prompts" ? undefined : !!ws && existsSync(join(ws, ".pi", def.store, `${def.name}.md`));
    // An inline wolf.yaml `identity:` outranks agent/AGENTS.md: the card says the edited file is not the one in use.
    const inline =
      defId === "identity" && svc.opts.identityFile && resolve(svc.opts.identityFile) !== resolve(overridePath(home, "identity"))
        ? svc.opts.identityFile
        : undefined;
    return {
      ...def,
      ...resolvePrompt(defId, home),
      ...(def.store === "identity" ? {} : { defaultText: resolvePrompt(defId).text }),
      kind: "editable" as const,
      scope: "wolf" as const,
      ...(MEMORY_PROMPT_CONTRACTS[defId] ? { contract: MEMORY_PROMPT_CONTRACTS[defId] } : {}),
      ...(projectOverride === undefined ? {} : { projectOverride }),
      ...(inline ? { inlineIdentity: inline } : {}),
      ...(defId === "identity" ? { hasOriginal: hasOriginalIdentity(home) } : {}),
    };
  };
  const readOnly = readOnlyCatalog({ blocks: svc.opts.promptBlocks ?? [], tools: svc.opts.toolInfos ?? [] }).map((e) => ({
    id: e.id,
    group: e.group,
    label: e.label,
    editable: false as const,
    text: e.text,
    source: "default" as const,
    etag: promptEtag(e.text),
    kind: e.kind,
    file: e.file,
    user: e.user,
    scope: e.scope,
    ...(e.contract ? { contract: e.contract } : {}),
    placeholders: e.placeholders,
    ...(e.shape ? { shape: e.shape } : {}),
    ...(e.partOf ? { partOf: e.partOf } : {}),
    ...(e.position ? { position: e.position } : {}),
    ...(e.sentWhen ? { sentWhen: e.sentWhen } : {}),
    ...(e.parts ? { parts: e.parts } : {}),
    ...(e.placeholderNotes ? { placeholderNotes: e.placeholderNotes } : {}),
  }));
  if (id === undefined) return c.json(200, { prompts: [...PROMPTS.map((p) => view(p.id)), ...readOnly] });
  const ro = readOnly.find((p) => p.id === id);
  if (ro) {
    if (c.req.method === "GET") return c.json(200, ro);
    throw new HttpError("forbidden", `prompt "${id}" is not editable per wolf`);
  }
  if (!promptDef(id)) throw new HttpError("not_found", `unknown prompt "${id}"`);
  if (c.req.method === "GET") return c.json(200, view(id));
  const ifMatch = typeof c.req.headers["if-match"] === "string" ? c.req.headers["if-match"].replace(/^"|"$/g, "") : undefined;
  if (ifMatch === undefined) throw new HttpError("invalid_request", "If-Match is required: send the etag of the prompt you loaded");
  try {
    if (c.req.method === "DELETE") resetPromptOverride(home, id, ifMatch);
    else {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of c.req) {
        size += (chunk as Buffer).length;
        // JSON escaping can inflate the text, so allow the cap times six plus slack; the exact cap is checked on the decoded text.
        if (size > PROMPT_MAX_BYTES * 6 + 1024) throw new HttpError("too_large", `prompt text is over ${PROMPT_MAX_BYTES} bytes`, size);
        chunks.push(chunk as Buffer);
      }
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = undefined;
      }
      const text = (body as { text?: unknown } | undefined)?.text;
      if (typeof text !== "string") throw new HttpError("invalid_request", "body must be {text: string}");
      writePromptOverride(home, id, text, ifMatch);
    }
    return c.json(200, view(id));
  } catch (e) {
    if (e instanceof PromptWriteError && e.code === "placeholder")
      throw new HttpError("invalid_request", e.message, undefined, {
        kind: "placeholder",
        missing: e.placeholders?.missing ?? [],
        unknown: e.placeholders?.unknown ?? [],
      });
    if (e instanceof PromptWriteError)
      throw new HttpError(
        {
          unknown: "not_found",
          not_editable: "forbidden",
          too_large: "too_large",
          stale: "precondition_failed",
          invalid: "invalid_request",
          placeholder: "invalid_request",
        }[e.code] as ErrorCode,
        e.message,
      );
    throw e;
  }
}

const START_AT = "compaction.startAt";

/** The settings routes. Secrets only leave through reveal. */
async function settings(c: RouteCtx, kind: "get" | "put" | "reveal" | "restart"): Promise<void> {
  const { svc } = c;
  if (!svc.opts.configFile) throw new HttpError("not_found", "this wolf has no wolf.yaml to configure");
  const store = svc.settingsStore()!;
  const wait = () => {
    const min = svc.opts.restartMinUptimeMs ?? 60_000;
    const up = svc.opts.uptimeMs ? svc.opts.uptimeMs() : process.uptime() * 1000;
    return Math.max(0, Math.ceil((min - up) / 1000));
  };
  const view = () => ({
    ...store.view(
      (svc.opts.tierModels ?? {}) as Record<string, string>,
      !!svc.opts.restart,
      wait(),
      svc.name,
      svc.opts.tierProviders as Record<string, string> | undefined,
    ),
    ...(svc.subagentCaps() ? { subagentCaps: svc.subagentCaps() } : {}),
  });
  try {
    if (kind === "get") return c.json(200, view());
    if (kind === "restart") {
      if (!svc.opts.restart) throw new HttpError("conflict", "nothing supervises this wolfd, so it would not come back; restart it from its supervisor");
      const retry = wait();
      if (retry > 0)
        throw new HttpError("rate_limited", `this wolfd started less than a minute ago; restart again in ${retry}s`, undefined, { retryAfterSeconds: retry });
      const restart = svc.opts.restart;
      c.json(200, { restarting: true });
      c.res.once("finish", () => setTimeout(restart, 20));
      return;
    }
    const raw = await c.body();
    if (kind === "reveal") {
      const body = RevealBodySchema.safeParse(raw);
      if (!body.success) throw new HttpError("invalid_request", "body must be {source: env|config, name}");
      return c.json(200, { name: body.data.name, value: store.reveal(body.data.source, body.data.name) });
    }
    const body = PutWolfSettingsBodySchema.safeParse(raw);
    if (!body.success) throw new HttpError("invalid_request", "body must be {set: {<dotted key>: value|null}}");
    const ifMatch = typeof c.req.headers["if-match"] === "string" ? c.req.headers["if-match"].replace(/^"|"$/g, "") : undefined;
    const apply = svc.opts.applyCompactionStartAt;
    store.write(body.data.set, ifMatch, apply ? [START_AT] : []);
    if (apply && Object.hasOwn(body.data.set, START_AT)) apply((body.data.set[START_AT] as number | null) ?? undefined);
    return c.json(200, view());
  } catch (e) {
    if (e instanceof SettingsError) throw new HttpError(e.code, e.message);
    throw e;
  }
}

export function settingsRoutes(): RouteDef[] {
  return [
    { key: "GET /v1/wolves/:name/settings", wolfScoped: true, handler: (c) => settings(c, "get") },
    { key: "PUT /v1/wolves/:name/settings", wolfScoped: true, handler: (c) => settings(c, "put") },
    { key: "POST /v1/wolves/:name/settings/reveal", wolfScoped: true, handler: (c) => settings(c, "reveal") },
    { key: "POST /v1/wolves/:name/settings/restart", wolfScoped: true, handler: (c) => settings(c, "restart") },
    { key: "GET /v1/wolves/:name/system-maps", wolfScoped: true, handler: (c) => c.json(200, { maps: CORE_SYSTEM_MAPS }) },
    { key: "GET /v1/wolves/:name/prompts", wolfScoped: true, handler: (c) => prompt(c, undefined) },
    { key: "GET /v1/wolves/:name/prompts/:id", wolfScoped: true, handler: (c) => prompt(c, c.params.id) },
    { key: "PUT /v1/wolves/:name/prompts/:id", wolfScoped: true, handler: (c) => prompt(c, c.params.id) },
    { key: "DELETE /v1/wolves/:name/prompts/:id", wolfScoped: true, handler: (c) => prompt(c, c.params.id) },
  ];
}
