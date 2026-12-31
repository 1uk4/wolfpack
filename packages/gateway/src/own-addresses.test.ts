import { describe, expect, it } from "vitest";
import { linuxAddresses } from "./own-addresses.js";

const FIB_TRIE = `Id 52:
  +-- 203.0.113.0/24 2 0 2
     |-- 203.0.113.9
        /32 universe UNICAST
Main:
  +-- 0.0.0.0/4 2 0 2
     |-- 0.0.0.0
        /0 universe UNICAST
     |-- 10.0.0.0
        /24 link UNICAST
Local:
  +-- 0.0.0.0/1 3 0 5
     +-- 10.0.0.0/24 2 0 2
        |-- 10.0.0.31
           /32 host LOCAL
        |-- 10.0.0.255
           /32 link BROADCAST
     |-- 93.184.216.34
        /32 host LOCAL
     +-- 127.0.0.0/8 2 0 2
        |-- 127.0.0.0
           /8 host LOCAL
        |-- 127.0.0.1
           /32 host LOCAL
`;
const IF_INET6 = `00000000000000000000000000000001 01 80 10 80       lo
fd120000000000000000000000000a05 03 40 00 00  wlan0
fe80000000000000f45d456d4f9d53c4 100 40 20 80 veth1234567
`;
const IPV4 = ["10.0.0.31", "93.184.216.34", "127.0.0.0", "127.0.0.1"];

const failed = (code: string) => Object.assign(new Error(code), { code });
const files = (fibTrie: string | Error, ifInet6: string | Error) => (path: string) => {
  const found = { "/proc/self/net/fib_trie": fibTrie, "/proc/self/net/if_inet6": ifInet6 }[path] ?? failed("ENOENT");
  if (found instanceof Error) throw found;
  return found;
};

describe("this machine's addresses read from /proc", () => {
  it("are the local IPv4 routes and every IPv6 address, public and private", () => {
    expect(linuxAddresses(files(FIB_TRIE, IF_INET6))).toEqual([
      ...IPV4,
      "0000:0000:0000:0000:0000:0000:0000:0001",
      "fd12:0000:0000:0000:0000:0000:0000:0a05",
      "fe80:0000:0000:0000:f45d:456d:4f9d:53c4",
    ]);
  });

  it("are the IPv4 ones alone on a kernel without IPv6, or with it switched off", () => {
    expect(linuxAddresses(files(FIB_TRIE, failed("ENOENT")))).toEqual(IPV4);
    expect(linuxAddresses(files(FIB_TRIE, ""))).toEqual(IPV4);
  });

  it.each([
    ["no IPv4 file", failed("ENOENT"), IF_INET6],
    ["an unreadable IPv4 file", failed("EACCES"), IF_INET6],
    ["an unreadable IPv6 file", FIB_TRIE, failed("EACCES")],
    ["an empty IPv4 file", "", IF_INET6],
    ["an IPv4 file cut short", FIB_TRIE.slice(0, -10), IF_INET6],
    ["an unknown IPv4 line", FIB_TRIE.replace("/32 host LOCAL", "/32 host"), IF_INET6],
    ["a local route with no address before it", "Local:\n        /32 host LOCAL\n", IF_INET6],
    ["an IPv6 file cut short", FIB_TRIE, IF_INET6.slice(0, 80)],
    ["an unknown IPv6 line", FIB_TRIE, "fd12::a05 03 40 00 00 wlan0\n"],
    ["no address at all", "Main:\n", ""],
  ])("are refused as a whole for %s", (_, fibTrie, ifInet6) => {
    expect(() => linuxAddresses(files(fibTrie, ifInet6))).toThrow(/ENOENT|EACCES|address list/);
  });

  const route = (address: string) => `     |-- ${address}\n        /32 host LOCAL\n`;
  const trie = (...addresses: string[]) => `Local:\n${addresses.map(route).join("")}`;
  const inTurn = (...tries: string[]) => {
    let next = 0;
    return (path: string) => (path.endsWith("fib_trie") ? (tries[next++] ?? tries.at(-1) ?? "") : "");
  };

  it("are read until two reads in a row agree, in any order", () => {
    const full = trie("127.0.0.1", "192.0.2.7", "198.51.100.7");
    const reordered = trie("198.51.100.7", "127.0.0.1", "192.0.2.7");
    expect(linuxAddresses(inTurn(trie("127.0.0.1", "192.0.2.7"), full, reordered)).sort()).toEqual(["127.0.0.1", "192.0.2.7", "198.51.100.7"]);
  });

  it("are refused when no two reads in a row agree", () => {
    let reads = 0;
    const changing = (path: string) => (path.endsWith("fib_trie") ? trie("127.0.0.1", `192.0.2.${++reads}`) : "");
    expect(() => linuxAddresses(changing)).toThrow(/address list kept changing/);
  });

  it("are refused when 127.0.0.1 is missing, as the read was incomplete", () => {
    expect(() => linuxAddresses(files(trie("192.0.2.7"), "00000000000000000000000000000001 01 80 10 80       lo\n"))).toThrow(/address list is incomplete/);
  });
});
