import { readFileSync } from "node:fs";
import { isIP } from "node:net";

type Read = (path: string) => string;

const NOT_A_ROUTE = /^(?:\S.*:| *\+-- [\d.]+\/\d+ \d+ \d+ \d+)$/;
const LEAF = /^ *\|-- (\S+)$/;
const ROUTE = /^ *\/\d+ \S+ ([A-Z]+)(?: tos =\d+)?$/;
const IPV6_LINE = /^([0-9a-f]{32}) [0-9a-f]{2,} [0-9a-f]{2} [0-9a-f]{2} [0-9a-f]{2} +\S+$/;

const unparsed = () => new Error("this machine's address list could not be parsed");

function lines(text: string): string[] {
  if (!text.endsWith("\n")) throw unparsed();
  return text.slice(0, -1).split("\n");
}

function localRoutes(fibTrie: string): string[] {
  const local: string[] = [];
  let leaf: string | undefined;
  for (const line of lines(fibTrie)) {
    const type = ROUTE.exec(line)?.[1];
    if (type !== undefined) {
      if (leaf === undefined) throw unparsed();
      if (type === "LOCAL") local.push(leaf);
      continue;
    }
    leaf = LEAF.exec(line)?.[1];
    if (leaf === undefined ? !NOT_A_ROUTE.test(line) : isIP(leaf) !== 4) throw unparsed();
  }
  return local;
}

function interfaceAddresses(ifInet6: string): string[] {
  if (ifInet6 === "") return [];
  return lines(ifInet6).map((line) => {
    const hex = IPV6_LINE.exec(line)?.[1];
    if (hex === undefined) throw unparsed();
    return (hex.match(/.{4}/g) ?? []).join(":");
  });
}

function ifInet6UnlessIpv6IsOff(read: Read): string {
  try {
    return read("/proc/self/net/if_inet6");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function readOnce(read: Read): string[] {
  const ipv4 = localRoutes(read("/proc/self/net/fib_trie"));
  return [...new Set([...ipv4, ...interfaceAddresses(ifInet6UnlessIpv6IsOff(read))])];
}

const TRIES = 5;

export function linuxAddresses(read: Read = (path) => readFileSync(path, "utf8")): string[] {
  let previous = new Set(readOnce(read));
  for (let attempt = 1; attempt < TRIES; attempt++) {
    const own = readOnce(read);
    if (own.length === previous.size && own.every((address) => previous.has(address))) {
      if (!own.includes("127.0.0.1")) throw new Error("this machine's address list is incomplete");
      return own;
    }
    previous = new Set(own);
  }
  throw new Error("this machine's address list kept changing while it was read");
}
