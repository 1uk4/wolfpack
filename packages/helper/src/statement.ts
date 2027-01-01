import { canonicalJson, signedText } from "@wolfpack/protocol/helper";

export * from "@wolfpack/protocol/helper";

export const sameList = (a: string[], b: string[]): boolean => canonicalJson(a) === canonicalJson(b);

export const signedBytes = (statement: string): Buffer => Buffer.from(signedText(statement), "utf8");
