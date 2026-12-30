import { BlockList, isIP } from "node:net";

export type AddressClass = "public" | "private" | "forbidden";

// One list per family: in one list, Node's IPv4-mapped rules also match plain IPv4 addresses.
function list(family: "ipv4" | "ipv6", subnets: [string, number][]): BlockList {
  const out = new BlockList();
  for (const [address, prefix] of subnets) out.addSubnet(address, prefix, family);
  return out;
}

const private4 = list("ipv4", [
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
]);
const forbidden4 = list("ipv4", [
  ["0.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
  ["100.100.100.200", 32],
  ["168.63.129.16", 32],
]);
const global6 = list("ipv6", [["2000::", 3]]);
const private6 = list("ipv6", [["fc00::", 7]]);
const forbidden6 = list("ipv6", [
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fd00:ec2::254", 128],
  ["fd20:ce::254", 128],
]);

function embedded4(address: string): string | undefined {
  // The URL parser writes every IPv6 address one way: hex groups, longest zero run as "::".
  const [head = "", tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");
  const groups = [...left, ...zeros, ...right].map((g) => Number.parseInt(g, 16));
  const prefix = groups.slice(0, 6).join(",");
  if (prefix !== "0,0,0,0,0,65535" && prefix !== "100,65435,0,0,0,0") return undefined;
  const [high = 0, low = 0] = groups.slice(6);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** Anything not recognised as public or private is forbidden. */
export function classifyAddress(address: string): AddressClass {
  if (isIP(address) === 4) return forbidden4.check(address) ? "forbidden" : private4.check(address) ? "private" : "public";
  if (isIP(address) !== 6 || address.includes("%")) return "forbidden";
  const inner = embedded4(address);
  if (inner !== undefined) return classifyAddress(inner);
  if (forbidden6.check(address, "ipv6")) return "forbidden";
  if (private6.check(address, "ipv6")) return "private";
  return global6.check(address, "ipv6") ? "public" : "forbidden";
}
