import { WolfLoopDraftBodySchema, WolfLoopRunBodySchema } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { RouteDef } from "./router.js";

export function loopsRoutes(): RouteDef[] {
  return [
    {
      key: "POST /v1/wolves/:name/loops/draft",
      wolfScoped: true,
      handler: async (c) => {
        // One helper model call on the MAIN tier; no thread, no work write. A failed draft is an engine_error (the hub answers 502).
        const b = WolfLoopDraftBodySchema.safeParse(await c.body());
        if (!b.success) throw new HttpError("invalid_request", "body must be {domain, description, current?}");
        try {
          return c.json(200, await c.svc.threads.draftLoop(b.data));
        } catch (e) {
          if (e instanceof HttpError) throw e;
          throw new HttpError("engine_error", (e as Error).message);
        }
      },
    },
    {
      key: "POST /v1/wolves/:name/loops/run",
      wolfScoped: true,
      handler: async (c) => {
        // workerd's loop.run command lands here. The run starts in its own thread and this answers at once; the hub gets the result later.
        const b = WolfLoopRunBodySchema.safeParse(await c.body());
        if (!b.success) throw new HttpError("invalid_request", "body must be {workId, runId, whenBusy}");
        return c.json(200, await c.svc.threads.startLoop(b.data));
      },
    },
  ];
}
