import type { ConnectionsOptions } from "../connections.js";
import type { OAuthPort } from "../sign-ins.js";

type Fakes = Partial<Pick<ConnectionsOptions, "connect" | "requester">> & { oauth?: Partial<OAuthPort> };

const missing = (name: string) => (): never => {
  throw new Error(`this test gave no fake for ${name}`);
};

export function testOptions({ oauth, ...options }: Omit<ConnectionsOptions, "connect" | "requester" | "oauth"> & Fakes): ConnectionsOptions {
  return {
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
