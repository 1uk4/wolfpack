import { HttpError } from "../http-error.js";
import type { RouteDef } from "./router.js";

export function usageRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves/:name/usage",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const machine = c.url.searchParams.get("machine");
        if (!machine) throw new HttpError("invalid_request", "machine is required");
        const ledger = svc.opts.usageLedger;
        if (!ledger) return c.json(200, { machine, days: [] });
        await ledger.settled?.();
        await ledger.refresh?.();
        return c.json(
          200,
          await svc.usage.summarizeWolf(ledger.dir, {
            wolf: c.params.name,
            machine,
            ownMachine: svc.usage.machineId(svc.opts.env),
            ...(ledger.priceOverride ? { priceOverride: ledger.priceOverride } : {}),
          }),
        );
      },
    },
  ];
}
