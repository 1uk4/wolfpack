import type { V1Api } from "@wolfpack/client";
import type {
  ClaimToolAskBody,
  ConnectionChange,
  FileToolAskBody,
  ListToolAsksResponse,
  SignInChange,
  ToolAskResponse,
  ToolAskResultBody,
} from "@wolfpack/protocol";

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

export interface ToolAsksHub {
  file(body: FileToolAskBody): Promise<ToolAskResponse>;
  list(): Promise<ListToolAsksResponse>;
  claim(id: string, body: ClaimToolAskBody): Promise<ToolAskResponse>;
  report(id: string, body: ToolAskResultBody): Promise<unknown>;
}

export type SealPort = Pick<
  typeof import("@wolfpack/client/runtime"),
  "generateMachineKeyPair" | "unseal" | "connectionSealContext" | "signInSealContext" | "googleClientSealContext"
>;
