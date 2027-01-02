import { createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createService, initState, loadState, type Config, type Reply } from "@wolfpack/helper";
import { type Statement } from "@wolfpack/protocol/helper";

export interface Delivered {
  statement: string;
  signature: string;
  sealed?: string | undefined;
}
export interface Answer {
  changeId: string;
  version: number;
  outcome: "applied" | "waiting" | "refused";
  code?: string;
}
interface HelperState {
  version: number;
  blocks: { service: string; tool?: string }[];
  users: { user: string; services: { service: string; rules: { tool: string; mode: string }[] }[] }[];
  waiting: { statement: string }[];
}

export async function createLockedHelper(stateDir: string, identity: Pick<Config, "hostId" | "helperId" | "wolves">) {
  const publicKey = await initState(stateDir, identity.helperId);
  let config: Config;
  let service: ReturnType<typeof createService>;

  const boot = () => {
    service = createService({
      config,
      loaded: loadState(stateDir, config.helperId),
      stateDir,
      backend: { tool: async () => undefined, list: async () => ({ tools: [], omitted: 0 }) },
      log: () => {},
      reload: () => config,
    });
  };
  const state = (): HelperState => JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  const statements = () => state().waiting.map((w) => JSON.parse(w.statement) as Statement);
  const waitingList = async () => {
    const list = (await service({ root: true }, { op: "list" })) as Reply & { stateHash: string; changes: { changeId: string; sha256: string }[] };
    if (!list.ok) throw new Error(list.error);
    return list;
  };
  const answerFor = async (changeId: string): Promise<Answer> => (await service.outbox()).find((a) => a.changeId === changeId)!;

  return {
    publicKey,
    start(hubKeyPem: string): void {
      config = { format: 1, ...identity, hubKey: createPublicKey(hubKeyPem) };
      boot();
    },
    restart: boot,
    listWolves(wolves: Config["wolves"]): void {
      config = { ...config, wolves };
      boot();
    },
    backup(): () => void {
      const saved = readFileSync(join(stateDir, "state.json"));
      return () => {
        writeFileSync(join(stateDir, "state.json"), saved);
        boot();
      };
    },

    /** Judges one delivery. The answer counts as not yet taken until `taken` says so. */
    async handle(delivered: Delivered): Promise<Answer> {
      const answer = await service.deliver(delivered);
      if (!answer) throw new Error("no outcome");
      return answer;
    },
    async approve(changeId: string): Promise<Answer> {
      const { stateHash, changes } = await waitingList();
      const change = changes.find((c) => c.changeId === changeId);
      const reply = await service({ root: true }, { op: "approve", changeId, sha256: change?.sha256, stateHash, inWolfFiles: false });
      if (!reply.ok) throw new Error(reply.error);
      return answerFor(changeId);
    },
    async reject(changeId: string): Promise<Answer> {
      const reply = await service({ root: true }, { op: "reject", changeId });
      if (!reply.ok) throw new Error(reply.error);
      return answerFor(changeId);
    },
    async disconnect(user: string, id: string): Promise<void> {
      const reply = await service({ root: true }, { op: "disconnect", user, service: id });
      if (!reply.ok) throw new Error(reply.error);
    },

    /** What the hub has not yet said 200 to; the helper sends these before it fetches and before its status. */
    unsent: (): Promise<Answer[]> => service.outbox(),
    taken: (answer: Answer): Promise<void> => service.taken(answer as Parameters<typeof service.taken>[0]),
    async status(): Promise<{ version: number; localDisconnects: { user: string; service: string; at: number }[] }> {
      const reply = await service({ operator: true }, { op: "status" });
      return reply as unknown as { version: number; localDisconnects: { user: string; service: string; at: number }[] };
    },

    get version() {
      return state().version;
    },
    get blocks() {
      return state().blocks;
    },
    get waiting() {
      return statements().filter((s) => s.expiresAt > Date.now());
    },
    holds(user: string, id: string): boolean {
      const stored = state().users.some((u) => u.user === user && u.services.some((s) => s.service === id));
      return stored || statements().some((s) => s.user === user && s.change.kind === "key" && s.change.service === id);
    },
    rules(user: string, id: string): [string, string][] {
      const found = state()
        .users.find((u) => u.user === user)
        ?.services.find((s) => s.service === id);
      return (found?.rules ?? []).filter((r) => r.mode !== "off").map((r) => [r.tool, r.mode]);
    },
  };
}
