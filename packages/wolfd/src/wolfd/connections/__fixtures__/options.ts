import type { ConnectionsHub, ConnectionsOptions, OAuthPort, RuleSource } from "@wolfpack/connections";
import { denFolder } from "../den-folder.js";

type Fakes = Partial<Pick<ConnectionsOptions, "connect" | "requester">> & { oauth?: Partial<OAuthPort> };

const missing = (name: string) => (): never => {
  throw new Error(`this test gave no fake for ${name}`);
};

type Given = Omit<ConnectionsOptions, "connect" | "requester" | "oauth" | "folder" | "hub" | "rules"> & { den: string; hub: ConnectionsHub & RuleSource; rules?: RuleSource };

export function testOptions({ oauth, den, ...options }: Given & Fakes): ConnectionsOptions {
  return {
    folder: denFolder(den),
    rules: options.hub,
    connect: missing("connect"),
    requester: missing("requester"),
    ...options,
    oauth: {
      startSignIn: missing("oauth.startSignIn"),
      finishSignIn: missing("oauth.finishSignIn"),
      revokeToken: missing("oauth.revokeToken"),
      tokenKeeper: missing("oauth.tokenKeeper"),
      ...oauth,
    },
  };
}
