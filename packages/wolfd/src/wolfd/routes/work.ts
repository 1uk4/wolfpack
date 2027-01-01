import { WolfFlushObservationsBodySchema, WolfGraduationBusyBodySchema, WolfGraduationPromoteBodySchema } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import { flushWorkObservations } from "../hub/hub-observations.js";
import type { RouteDef } from "./router.js";

function firstLine(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
}

const NO_WORK_API = "no Work API configured on this wolf (WORK_ENDPOINT / WORK_TOKEN)";

/** The work routes: the item list and record, and the three commands workerd sends (observation flush, graduation busy, graduation promote). */
export function workRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves/:name/work",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const domain = c.url.searchParams.get("domain");
        if (!domain) throw new HttpError("invalid_request", "domain is required");
        const flag = c.url.searchParams.get("graduated");
        if (flag !== null && flag !== "true" && flag !== "false") throw new HttpError("invalid_request", "graduated must be true or false");
        const r = await svc.memory.readWorkList(domain, flag === "true", svc.opts.work ?? {});
        if (r.kind === "unconfigured") throw new HttpError("memory_unavailable", NO_WORK_API);
        if (r.kind === "error") throw new HttpError("engine_error", `work API: ${r.message}`);
        return c.json(200, { items: r.items });
      },
    },
    {
      key: "GET /v1/wolves/:name/work/:id/record",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        if (!svc.memory.isWorkId(c.params.id)) throw new HttpError("invalid_request", "malformed work item id");
        const r = await svc.memory.readWorkRecord(c.params.id, svc.opts.work ?? {});
        if (r.kind === "unconfigured") throw new HttpError("memory_unavailable", NO_WORK_API);
        if (r.kind === "not_found") throw new HttpError("not_found", `work item ${c.params.id}`);
        if (r.kind === "error") throw new HttpError("engine_error", `work API: ${r.message}`);
        return c.json(200, r.value);
      },
    },
    {
      key: "POST /v1/wolves/:name/work/observations/flush",
      wolfScoped: true,
      handler: async (c) => {
        // F7-8: workerd's observations.flush command lands here. Pushes this item's pooled tagged observations to the hub.
        const { svc } = c;
        const fb = WolfFlushObservationsBodySchema.safeParse(await c.body());
        if (!fb.success) throw new HttpError("invalid_request", "body must be {workId}");
        if (!svc.opts.den || !svc.opts.hubEvents) throw new HttpError("memory_unavailable", "this wolf has no den or hub to push observations to");
        const pushed = await flushWorkObservations({ den: svc.opts.den, workId: fb.data.workId, wolf: c.params.name, target: svc.opts.hubEvents }).catch(
          (e: unknown) => {
            console.error(`[wolfd] observation flush failed: ${firstLine(e)}`);
            throw new HttpError("memory_unavailable", "the hub did not take the observations");
          },
        );
        return c.json(200, pushed);
      },
    },
    {
      key: "POST /v1/wolves/:name/work/graduation/busy",
      wolfScoped: true,
      handler: async (c) => {
        // F7-9: workerd's graduation.busy command lands here. The hub refuses a graduation preview while the assignee's feature thread runs.
        const bb = WolfGraduationBusyBodySchema.safeParse(await c.body());
        if (!bb.success) throw new HttpError("invalid_request", "body must be {workId}");
        const reason = c.svc.graduation.threadRunningReason(bb.data.workId);
        return c.json(200, { busy: reason !== undefined, ...(reason ? { reason } : {}) });
      },
    },
    {
      key: "POST /v1/wolves/:name/work/graduation/promote",
      wolfScoped: true,
      handler: async (c) => {
        // F9d: workerd's graduation.promote command lands here: the item graduated while this machine was away. Closes its threads as the live event does; promotes once per item.
        const pb = WolfGraduationPromoteBodySchema.safeParse(await c.body());
        if (!pb.success) throw new HttpError("invalid_request", "body must be {workId}");
        return c.json(200, { status: await c.svc.graduation.onGraduationCommand(pb.data.workId) });
      },
    },
  ];
}
