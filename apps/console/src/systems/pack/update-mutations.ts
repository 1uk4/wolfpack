// Whole-machine update commands: update.run {force?, clearFailed?} and update.rollback. The machine answers once the update is started; its phases come back through presence.
import type { MutationDef } from "../../shared/query/hooks";
import { ranCommand, ranUpdate } from "../../shared/app/command-result";
import type { Api } from "../../shared/sdk";
import { markPendingUpdate } from "./pending-update";
import { keys } from "./service";

type Command = Parameters<Api["machines"]["command"]>[0]["body"];
const refresh = () => [keys.machines(), keys.health(), keys.updates()];

export const updateMutations = {
  /** Update the machine to its channel's bundle. `force`: restart wolfd now even if wolves are busy. `clearFailed`: Retry after a failure. */
  runMachineUpdate: (api: Api): MutationDef<{ machine: string; force?: boolean; clearFailed?: boolean; channel?: "stable" | "main" }, unknown> => ({
    mutationFn: async (v) => {
      const r = await ranUpdate(
        api.machines.command({
          path: { id: v.machine },
          body: {
            kind: "update.run",
            args: { ...(v.channel ? { channel: v.channel } : {}), ...(v.force ? { force: true } : {}), ...(v.clearFailed ? { clearFailed: true } : {}) },
          } as Command,
        }),
      );
      markPendingUpdate(v.machine);
      return r;
    },
    invalidate: refresh,
  }),
  /** Put the previous version back (update.rollback). */
  rollbackMachine: (api: Api): MutationDef<{ machine: string }, unknown> => ({
    mutationFn: async (v) => {
      const r = await ranCommand(api.machines.command({ path: { id: v.machine }, body: { kind: "update.rollback", args: {} } as Command }));
      markPendingUpdate(v.machine);
      return r;
    },
    invalidate: refresh,
  }),
};
