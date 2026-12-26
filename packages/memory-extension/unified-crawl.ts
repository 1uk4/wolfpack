/**
 * Crawl planning for durable wolves (pi-durable): the plan tools plus `crawl_start`, which opens the questionnaire.
 *
 * pi starts it with /wolf:crawl (index.ts); a durable wolf has no slash commands, so the model calls `crawl_start`.
 * Whether the plan is gathered by interview is an explicit host capability (`context.capabilities.askCards`, see
 * crawl-interview.ts); without it, or with `draft`, the plan is drafted deterministically. The planning logic itself is
 * shared with pi (crawl-core.ts).
 * While a conversation is planning, the durable observer skips it (crawl-mode.ts); crawl_finalize / crawl_cancel end it.
 * Running and releasing a finalized plan (crawl_run / crawl_status / crawl_stop / crawl_release, the stepped-card port of
 * /wolf:crawl-run and /wolf:crawl-release) lives in unified-crawl-run.ts.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { defineExtension, Type, type ExtensionContext, type ToolContext, type Tool, type ToolResult } from "@wolfpack/engine/extension";
import { defineTypedTool, type DetailedToolResult } from "./typed-tool.js";
import { readDeclaredDomains } from "@wolfpack/kb-curate/librarian";
import { resolveDefaultDomain } from "@wolfpack/engine";
import { createCrawlCore, crawlPlanTools, type DraftOptions } from "./crawl-core.js";
import { buildCrawlDirective, canInterview } from "./crawl-interview.js";
import { crawlMode } from "./crawl-mode.js";
import { createCrawlService, type CrawlRunner } from "@wolfpack/memory";
import { kbPortFor } from "@wolfpack/wolfd/memory";
import { createCrawlRunTools, createDefaultRunner } from "./unified-crawl-run.js";

export interface CrawlConfig {
  defaultDomain?: string;
  /** Replace the run / emit entry points (tests: a real run needs an LLM, a real release the KB inbox). */
  runner?: Partial<CrawlRunner>;
}

const text = (t: string, extra: Partial<DetailedToolResult> = {}): ToolResult => ({ content: [{ type: "text", text: t }], ...extra });
const fail = (e: unknown, prefix = ""): ToolResult => text(`${prefix}${e instanceof Error ? e.message : String(e)}`, { isError: true });

export default function createCrawlExtension(config: CrawlConfig, context: ExtensionContext): ReturnType<typeof defineExtension> {
  const env = context.env ?? process.env;
  const askCards = context.capabilities?.askCards === true;
  const defaultDomain = resolveDefaultDomain(config.defaultDomain, context.domains);
  const crawlHome = env.WOLFPACK_CRAWL_HOME || join(context.wolfDen, "crawls");

  // Local KB mirror first; without one the service falls back to the hub registry (service.refreshDomains).
  const localDomains = (): Set<string> | null => {
    if (!env.KB_BASE || !env.KB_OPS) return null;
    try {
      return readDeclaredDomains({ kbBase: env.KB_BASE, opsRoot: env.KB_OPS, denLocal: env.KB_DEN_LOCAL ?? join(context.wolfDen, "kb") });
    } catch {
      return null;
    }
  };
  // Contributions are filed through the port into the wolf's inbox lane; receipts and the hub check are read through it (decision 0084).
  const kb = kbPortFor({ kbBase: env.KB_BASE ?? "", opsRoot: env.KB_OPS ?? "", denLocal: env.KB_DEN_LOCAL ?? join(context.wolfDen, "kb") }, env);
  const service = createCrawlService({ crawlHome, env, kb, runner: createDefaultRunner(context, env, config.runner), localDomains });
  const declaredDomains = () => service.declaredDomains();
  const core = createCrawlCore({ crawlHome, defaultDomain, declaredDomains });
  const docs = crawlPlanTools(Type as never, { scope: true });
  // The afterResponse hook already began planning when it saw the call; this repeats it for direct callers (tests, hosts
  // that run the tool without that hook) and refreshes the idle clock.
  const begin = (ctx: ToolContext) => crawlMode.begin(ctx.wolfDen, ctx.conversationId);

  const draft = (o: DraftOptions) => {
    mkdirSync(crawlHome, { recursive: true });
    return core.draft(o);
  };
  /** Fail closed: with no KB mirror and an unreadable hub registry the domain cannot be checked, so planning stops rather than skipping the check. */
  const domainsRefusal = (): ToolResult | undefined => {
    try {
      service.requireDomains();
      return undefined;
    } catch (e) {
      return fail(e);
    }
  };

  const run = createCrawlRunTools({
    core,
    service,
    env,
    crawlHome,
    askCards,
    // Whatever planning window is open ends when a run starts: a run must never leave observation paused.
    onRunStart: (ctx) => crawlMode.end(ctx.wolfDen, ctx.conversationId),
  });

  return defineExtension({
    name: "wolfpack-crawl",
    runtimes: ["pi-durable"], // the wolfd bundle (durable.ts); the pi TUI has its own /wolf:crawl commands
    tools: [
      defineTypedTool({
        name: "crawl_start",
        description:
          "Start planning a crawl (ingesting a directory into the KB). Returns the questionnaire to run (a questionnaire the owner submits once, raised with ask) " +
          "and then which crawl_* tools to call; with draft=true (or when no interview is possible) it drafts the plan directly from the arguments.",
        parameters: Type.Object({
          path: Type.Optional(Type.String({ description: "Absolute source directory; omit to have the user choose" })),
          domain: Type.Optional(Type.String({ description: "Pre-filled target KB domain" })),
          strategy: Type.Optional(Type.String({ description: "Pre-filled strategy: by-folder | by-pattern" })),
          depth: Type.Optional(Type.Number({ description: "Pre-filled folder depth" })),
          draft: Type.Optional(Type.Boolean({ description: "Skip the questionnaire and draft the plan deterministically (needs path)" })),
        }),
        async execute(args: { path?: string; domain?: string; strategy?: string; depth?: number; draft?: boolean }, ctx: ToolContext) {
          await service.refreshDomains();
          const interview = canInterview({ draftOnly: args.draft === true, hasUI: false, idle: true, askCards });
          begin(ctx); // the interview and any plan tool calls must never reach the den
          if (!interview) {
            if (!args.path) {
              crawlMode.end(ctx.wolfDen, ctx.conversationId);
              return fail("crawl_start needs `path` when it cannot interview the user (draft mode).");
            }
            try {
              const { plan, planPath } = draft({ path: args.path, domain: args.domain, strategy: args.strategy, depth: args.depth });
              return text(`Plan drafted: ${planPath} (status: draft, ${plan.batches.length} batch(es))\n\n${core.summarize(plan)}`);
            } catch (e) {
              crawlMode.end(ctx.wolfDen, ctx.conversationId); // a failed draft must not leave observation paused
              return fail(e, "crawl plan failed: ");
            }
          }
          const hints: string[] = [];
          if (args.domain) hints.push(`domain=${args.domain}`);
          if (args.strategy) hints.push(`strategy=${args.strategy}`);
          if (args.depth !== undefined) hints.push(`depth=${args.depth}`);
          const declared = declaredDomains();
          return text(
            buildCrawlDirective({
              src: args.path,
              ...(context.workspace ? { cwd: context.workspace } : {}),
              domains: declared ? [...declared] : null,
              defaultDomain,
              hints,
            }),
          );
        },
      }),

      defineTypedTool({
        name: "crawl_plan",
        ...docs.plan,
        async execute(args: DraftOptions, ctx: ToolContext) {
          await service.refreshDomains();
          {
            const refused = domainsRefusal();
            if (refused) return refused;
          }
          if (!core.isDir(args.path)) return fail(`source is not a directory: ${args.path}`);
          begin(ctx);
          try {
            const { plan, planPath } = draft(args);
            return text(`Plan written: ${planPath} (status: draft)\n\n${core.summarize(plan)}`, { details: { planPath, batches: plan.batches.length } });
          } catch (e) {
            crawlMode.end(ctx.wolfDen, ctx.conversationId);
            return fail(e, "crawl plan failed: ");
          }
        },
      }),

      defineTypedTool({
        name: "crawl_preview",
        ...docs.preview,
        async execute(args: { planPath?: string }) {
          try {
            const { p, plan } = core.load(args.planPath);
            return text(core.summarize(plan), { details: { planPath: p } });
          } catch (e) {
            return fail(e);
          }
        },
      }),

      defineTypedTool({
        name: "crawl_validate",
        ...docs.validate,
        async execute(args: { planPath?: string }) {
          await service.refreshDomains();
          {
            const refused = domainsRefusal();
            if (refused) return refused;
          }
          try {
            const r = core.validate(args.planPath);
            return text(r.ok ? "GATE PASSES — plan is ready to run." : `GATE FAILS:\n  ${r.failures.join("\n  ")}`, { details: r });
          } catch (e) {
            return fail(e);
          }
        },
      }),

      defineTypedTool({
        name: "crawl_finalize",
        ...docs.finalize,
        async execute(args: { planPath?: string }, ctx: ToolContext) {
          await service.refreshDomains();
          {
            const refused = domainsRefusal();
            if (refused) return refused;
          }
          try {
            const r = core.finalize(args.planPath);
            if (!r.ok) return text(`CANNOT FINALIZE — fix these first:\n  ${r.failures.join("\n  ")}`, { details: r });
            crawlMode.end(ctx.wolfDen, ctx.conversationId);
            return text(
              `Plan finalized → status: ready (${r.batches} batch(es)).\n   plan: ${r.planPath}\n\n` +
                `The plan is ready at that path. Run it with crawl_run when the user asks (it asks them about resume and concurrency itself and runs in the background).`,
              { details: r },
            );
          } catch (e) {
            return fail(e);
          }
        },
      }),

      defineTypedTool({
        name: "crawl_cancel",
        description: "Abandon the crawl planning in this conversation (the user does not want to continue). Resumes normal memory observation.",
        parameters: Type.Object({}),
        async execute(_args: unknown, ctx: ToolContext) {
          crawlMode.end(ctx.wolfDen, ctx.conversationId);
          return text("Crawl planning cancelled; memory observation resumes. Any drafted plan stays on disk.");
        },
      }),

      ...run.tools,
    ],
    // Shutdown: abort in-flight crawl runs and forget them.
    lifecycle: { stop: () => run.stop() },
  });
}
