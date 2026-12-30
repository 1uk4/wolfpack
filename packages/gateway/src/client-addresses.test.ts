import { afterEach, describe, expect, it } from "vitest";
import { fakeService } from "./__fixtures__/fake-service.js";
import { connect, fakeNetwork } from "./__fixtures__/connect.js";

let service: Awaited<ReturnType<typeof fakeService>>;
afterEach(() => service.close());

const refused = { kind: "refused_address", sent: false };
const needsApproval = { kind: "private_network", sent: false };
const asPublic = { url: "https://svc.test/mcp", approvedPrivateOrigin: undefined };

describe("addresses", () => {
  it.each([
    ["loopback", "127.0.0.1"],
    ["loopback IPv6", "::1"],
    ["link-local", "169.254.1.1"],
    ["link-local IPv6", "fe80::1"],
    ["cloud metadata", "169.254.169.254"],
    ["cloud metadata in a private IPv6 range", "fd00:ec2::254"],
    ["cloud metadata in the carrier range", "100.100.100.200"],
    ["unspecified", "0.0.0.0"],
    ["unspecified IPv6", "::"],
    ["multicast", "224.0.0.1"],
    ["multicast IPv6", "ff02::1"],
    ["mapped loopback", "::ffff:127.0.0.1"],
    ["mapped metadata", "::ffff:a9fe:a9fe"],
    ["NAT64 loopback", "64:ff9b::7f00:1"],
    ["mapped cloud metadata in the carrier range", "::ffff:100.100.100.200"],
    ["NAT64 metadata", "64:ff9b::a9fe:a9fe"],
  ])("refuses %s even for an approved private service", async (_, address) => {
    service = await fakeService();
    await expect(connect(service, {}, fakeNetwork(address))).rejects.toMatchObject(refused);
    expect(service.seen).toHaveLength(0);
  });

  it.each(["10.1.2.3", "172.31.0.1", "192.168.0.9", "100.64.0.1", "fd12::1", "::ffff:10.0.0.1", "64:ff9b::a00:1"])(
    "refuses private %s unless this exact origin is approved",
    async (address) => {
      service = await fakeService();
      await expect(connect(service, asPublic, fakeNetwork(address))).rejects.toMatchObject(needsApproval);
      await expect(connect(service, { approvedPrivateOrigin: "http://svc.test:1" }, fakeNetwork(address))).rejects.toMatchObject(needsApproval);
      await (await connect(service, {}, fakeNetwork(address))).close();
    },
  );

  it("allows a literal address only by the same rules", async () => {
    service = await fakeService();
    await expect(connect(service, { url: "https://127.0.0.1/mcp", approvedPrivateOrigin: "https://127.0.0.1" })).rejects.toMatchObject(refused);
    await expect(connect(service, { url: "https://[::ffff:127.0.0.1]/mcp" })).rejects.toMatchObject(refused);
  });

  it("refuses a name when any one of its addresses is not allowed", async () => {
    service = await fakeService();
    const network = {
      ...fakeNetwork(),
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
    };
    await expect(connect(service, asPublic, network)).rejects.toMatchObject(refused);
  });

  it.each(["10.0.0.5", "::ffff:10.0.0.5"])("refuses %s when it is one of this machine's own addresses", async (address) => {
    service = await fakeService();
    const network = { ...fakeNetwork(address), localAddresses: () => ["10.0.0.5"] };
    await expect(connect(service, {}, network)).rejects.toMatchObject(refused);
    expect(service.seen).toHaveLength(0);
  });

  it("requires https for public services, and private addresses for approved plain http", async () => {
    service = await fakeService();
    await expect(connect(service, { approvedPrivateOrigin: undefined }, fakeNetwork("93.184.216.34"))).rejects.toMatchObject(refused);
    await expect(connect(service, {}, fakeNetwork("93.184.216.34"))).rejects.toMatchObject(refused);
    expect(service.seen).toHaveLength(0);
  });

  it("asks for approval of a private plain http address, but not when some address is public", async () => {
    service = await fakeService();
    const unapproved = { approvedPrivateOrigin: undefined };
    await expect(connect(service, unapproved)).rejects.toMatchObject(needsApproval);
    const mixed = {
      ...fakeNetwork(),
      resolve: async () => [
        { address: "10.0.0.5", family: 4 },
        { address: "93.184.216.34", family: 4 },
      ],
    };
    await expect(connect(service, unapproved, mixed)).rejects.toMatchObject(refused);
    expect(service.seen).toHaveLength(0);
  });

  it("connects to the address it checked and checks again for every request", async () => {
    service = await fakeService();
    const dialled: string[] = [];
    let lookups = 0;
    const connection = await connect(
      service,
      {},
      {
        resolve: async () => [{ address: lookups++ < 1 ? "10.0.0.5" : "127.0.0.1", family: 4 }],
        dial: (address) => (dialled.push(address), "127.0.0.1"),
        localAddresses: () => [],
      },
    );
    await expect(connection.listTools()).rejects.toMatchObject(refused);
    expect(dialled).toEqual(["10.0.0.5"]);
  });
});
