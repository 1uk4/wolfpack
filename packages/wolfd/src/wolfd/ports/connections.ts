import type { V1Api } from "@wolfpack/client";
import type { ConnectionChange, SignInChange } from "@wolfpack/protocol";

type Api = V1Api["connections"];
type Args<K extends keyof Api> = NonNullable<Parameters<Api[K]>[0]>;

export interface ConnectionsHub {
  registerKey(publicKey: string): Promise<unknown>;
  changes(): Promise<{ changes: (ConnectionChange | SignInChange)[] }>;
  rules(): ReturnType<Api["rules"]>;
  ack(changeId: string, body: Args<"ackChange">["body"]): Promise<unknown>;
  reportStatus(connectionId: string, body: Args<"reportStatus">["body"]): Promise<unknown>;
  publishCatalogue(connectionId: string, body: Args<"publishCatalogue">["body"]): Promise<unknown>;
}

export type SealPort = Pick<
  typeof import("@wolfpack/client/runtime"),
  "generateMachineKeyPair" | "unseal" | "connectionSealContext" | "signInSealContext" | "googleClientSealContext"
>;
