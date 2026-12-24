import { WolfLoopRunBodySchema } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { RouteDef } from "./router.js";

export function loopsRoutes(): RouteDef[] {
  return [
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
