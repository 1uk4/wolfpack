import { checkV1Body, parseBody, readJson, send } from "../http.js";
import {
  KB_COMMIT_BODY_LIMIT,
  KbCommitListQuerySchema,
  KbCommitRequestSchema,
  KbDeleteRequestSchema,
  KbManifestDiffRequestSchema,
  KbMatchBodySchema,
  KbMoveRequestSchema,
  KbRestoreRequestSchema,
  KbRetireRequestSchema,
  KbSearchBodySchema,
  KbSectionRemoveRequestSchema,
  KbSettingsPatchSchema,
} from "@wolfpack/protocol";
import { writeActor } from "../actor.js";
import { HubError, v1Error } from "../errors.js";
import { matchKb, ollamaFromEnv } from "@wolfpack/kb-read/kb-match";
import { searchKb } from "@wolfpack/kb-read/kb-search";
import { listKbCommits } from "../../services/kb/kb-commit-list.js";
import { listDomainDirs, readKbEntryAsync } from "@wolfpack/kb-read/graph";
import { kbUsageReport } from "../../services/kb/kb-usage-report.js";
import type { Handler } from "../router.js";

export const KB_ROUTE_NAMES = [
  "hubKbSettings",
  "hubKbSettingsPatch",
  "hubKbRetire",
  "hubKbMove",
  "hubKbDelete",
  "hubKbRestore",
  "hubKbHistory",
  "hubKbCurationPlan",
  "hubKbMatch",
  "hubKbSearch",
  "hubKbCommit",
  "hubKbRemoveSection",
  "hubKbCommitList",
  "hubKbChanges",
  "hubKbDomains",
  "hubKbDomain",
  "hubKbEntry",
  "hubKbManifest",
  "hubKbManifestDiff",
  "hubKbUsage",
] as const;
type Name = (typeof KB_ROUTE_NAMES)[number];

const manageOne: Handler = async (ctx, { req, res, identity, m }) => {
  const { opts, kbManage } = ctx;
  const { ownerCaller } = ctx.gates;
  ownerCaller(identity); // owner devices only; checked before the body is read
  const actor = writeActor(req);
  const raw = await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
  const mg = kbManage!;
  if (m.name === "hubKbRetire") return send(res, 200, await mg.retire(actor, parseBody(KbRetireRequestSchema, raw)));
  if (m.name === "hubKbMove") return send(res, 200, await mg.move(actor, parseBody(KbMoveRequestSchema, raw)));
  if (m.name === "hubKbDelete") return send(res, 200, await mg.delete(actor, parseBody(KbDeleteRequestSchema, raw)));
  return send(res, 200, await mg.restore(actor, parseBody(KbRestoreRequestSchema, raw)));
};

export function createHubKbRoutes(): Record<Name, Handler> {
  return {
    hubKbSettings: async (ctx, { res, identity }) => {
      const { kbSettings } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      return send(res, 200, kbSettings.view());
    },
    hubKbSettingsPatch: async (ctx, { req, res, identity }) => {
      const { kbSettings, readBody } = ctx;
      const { ownerCaller } = ctx.gates;
      ownerCaller(identity);
      const body = parseBody(KbSettingsPatchSchema, await readBody(req));
      return send(res, 200, await kbSettings.patch(body));
    },
    hubKbRetire: manageOne,
    hubKbMove: manageOne,
    hubKbDelete: manageOne,
    hubKbRestore: manageOne,
    hubKbHistory: async (ctx, { res, params, identity }) => {
      const { kbManage } = ctx;
      const { ownerCaller } = ctx.gates;
      if (identity?.kind !== "worker") ownerCaller(identity); // history: an owner device, or a wolf token (the dispatch scope check admits wolf only)
      return send(res, 200, kbManage!.history(params.id));
    },
    hubKbCurationPlan: async (ctx, { res, identity }) => {
      const { kbSettings, curator, inboxRoot } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      return send(res, 200, await kbSettings.plan(inboxRoot, { curatorOn: curator?.status().enabled === true }));
    },
    hubKbMatch: async (ctx, { req, res, identity, m }) => {
      const { opts, kbMatchCache, readableDomains, roots, requireKbDomain } = ctx;
      const raw = await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
      if (!identity) throw new HubError("unauthenticated", "missing or invalid bearer token"); // dispatch already guarantees this; never fall through to "every domain"
      if (raw && typeof raw === "object" && "text" in raw) {
        // The v1 body: one text, the best matches as {id, score}. The {candidates} batch below is the release review's older shape.
        checkV1Body("POST", "/v1/kb/match", raw);
        const v = raw as { text: string; domain?: string };
        if (v.domain) requireKbDomain(identity, v.domain);
        const out = await matchKb(
          roots,
          [{ title: v.text.slice(0, 80), body: v.text, ...(v.domain ? { domain: v.domain } : {}) }],
          opts.ollama ?? ollamaFromEnv(),
          readableDomains(identity),
          kbMatchCache,
        );
        return send(res, 200, { matches: (out.results[0]?.matches ?? []).map((m) => ({ id: m.id, score: m.score })) });
      }
      const body = parseBody(KbMatchBodySchema, raw);
      for (const c of body.candidates) if (c.domain) requireKbDomain(identity, c.domain);
      return send(res, 200, await matchKb(roots, body.candidates, opts.ollama ?? ollamaFromEnv(), readableDomains(identity), kbMatchCache));
    },
    hubKbSearch: async (ctx, { req, res, identity }) => {
      const { opts, kbMatchCache, readableDomains, roots, requireKbDomain } = ctx;
      const body = parseBody(KbSearchBodySchema, await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      if (!identity) throw new HubError("unauthenticated", "missing or invalid bearer token");
      if (body.workspace) requireKbDomain(identity, body.workspace);
      return send(res, 200, await searchKb(roots, body, opts.ollama ?? ollamaFromEnv(), readableDomains(identity), kbMatchCache));
    },
    hubKbCommit: async (ctx, { req, res, identity }) => {
      const { opts, kbWriter } = ctx;
      const { ownerCaller } = ctx.gates;
      const actor = writeActor(req); // `system` cannot be asserted, so over HTTP this is the operator; a wolf is 403 below
      if (actor.kind !== "operator") throw new HubError("forbidden", "only the operator (or the in-process curator) may commit to the KB");
      const body = parseBody(KbCommitRequestSchema, await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      if (body.changes.some((c) => c.op === "delete")) ownerCaller(identity); // deleting KB entries needs an owner-marked login (hubd tokens owner)
      return send(res, 200, await kbWriter!.commit(actor, body));
    },
    hubKbRemoveSection: async (ctx, { req, res, identity }) => {
      const { opts, kbWriter } = ctx;
      const { ownerCaller } = ctx.gates;
      const actor = writeActor(req);
      if (actor.kind !== "operator") throw new HubError("forbidden", "only the operator may remove a KB section");
      const body = parseBody(KbSectionRemoveRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      ownerCaller(identity); // removing a section needs an owner-marked login
      return send(res, 200, await kbWriter!.removeSection(actor, body));
    },
    hubKbCommitList: async (ctx, { res, url, identity }) => {
      const { revisions, roots, requireKbDomain, readableKbDomains } = ctx;
      const { ownerCaller } = ctx.gates;
      const q = parseBody(KbCommitListQuerySchema, Object.fromEntries(url.searchParams));
      if (q.domain !== undefined) requireKbDomain(identity, q.domain); // first: a worker cannot probe which domains exist
      return send(
        res,
        200,
        listKbCommits(
          revisions,
          roots,
          q.domain !== undefined ? [q.domain] : readableKbDomains(identity),
          q,
          (() => {
            try {
              ownerCaller(identity);
              return true;
            } catch {
              return false;
            }
          })(),
        ),
      );
    },
    hubKbChanges: async (ctx, { res, url, params, identity }) => {
      const { revisions, requireKbDomain } = ctx;
      requireKbDomain(identity, params.domain);
      const q = url.searchParams;
      const sinceRaw = q.get("since");
      if (sinceRaw !== null && !/^\d{1,15}$/.test(sinceRaw)) throw new HubError("invalid_request", "since must be a non-negative integer");
      if (sinceRaw !== null && Number(sinceRaw) > 0 && q.get("epoch") === null) throw new HubError("invalid_request", "epoch is required when since > 0");
      const mb = q.get("maxBytes");
      if (mb !== null && !/^[1-9]\d{0,12}$/.test(mb)) throw new HubError("invalid_request", "maxBytes must be a positive integer");
      return send(
        res,
        200,
        revisions.changesSince(
          params.domain,
          sinceRaw === null ? 0 : Number(sinceRaw),
          q.get("epoch") ?? undefined,
          mb === null ? undefined : Math.min(Number(mb), KB_COMMIT_BODY_LIMIT),
        ),
      );
    },
    hubKbDomains: async (ctx, { res, identity }) => {
      const { readableDomains, registry } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      const readable = readableDomains(identity!); // a worker sees only its host's domains; undefined = every domain
      return send(res, 200, {
        items: (registry.list("domains") as { name: string }[]).filter((d) => !readable || readable.has(d.name)).map((d) => ({ id: d.name, name: d.name })),
        next: null,
      });
    },
    hubKbDomain: async (ctx, { res, params, identity }) => {
      const { readableDomains, registry } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      const readable = readableDomains(identity!);
      if (readable && !readable.has(params.domain!)) throw new HubError("not_found", "no such domain"); // same answer as an unknown one
      const d = registry.get("domains", params.domain!) as { name: string };
      return send(res, 200, { id: d.name, name: d.name });
    },
    hubKbEntry: async (ctx, { res, params, identity }) => {
      const { roots, readableKbDomains } = ctx;
      if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(params.id)) throw new HubError("invalid_request", "malformed entry id");
      // Only the readable domains are even read, so a forbidden entry is indistinguishable from a missing one (and backlinks never cross the grant).
      const entry = await readKbEntryAsync(roots, params.id, { onlyDomains: readableKbDomains(identity) });
      if (!entry) throw new HubError("not_found", "no such entry");
      return send(res, 200, entry);
    },
    hubKbManifest: async (ctx, { res, params, identity }) => {
      const { revisions, requireKbDomain } = ctx;
      requireKbDomain(identity, params.domain);
      return send(res, 200, revisions.manifest(params.domain));
    },
    hubKbManifestDiff: async (ctx, { req, res, params, identity }) => {
      const { opts, revisions, requireKbDomain } = ctx;
      requireKbDomain(identity, params.domain);
      const body = parseBody(KbManifestDiffRequestSchema, await readJson(req, { maxBytes: KB_COMMIT_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      return send(res, 200, revisions.diff(params.domain, body.files, body.maxBytes === undefined ? undefined : Math.min(body.maxBytes, KB_COMMIT_BODY_LIMIT)));
    },
    hubKbUsage: async (ctx, { res, params, identity }) => {
      const { kbUsageRef, readableDomains, roots } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity);
      if (!kbUsageRef) return send(res, 409, v1Error("kb_unavailable", "kb usage counters are not running").body);
      const readable = readableDomains(identity!);
      if ((readable && !readable.has(params.domain!)) || !listDomainDirs(roots.kbBase).includes(params.domain!))
        throw new HubError("not_found", "no such domain");
      return send(res, 200, await kbUsageReport(roots, kbUsageRef, params.domain!));
    },
  };
}
