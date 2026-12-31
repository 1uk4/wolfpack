import { networkInterfaces } from "node:os";
import { guardedRequesterOn } from "../guarded-fetch.js";
import { systemNetwork } from "../network.js";

const [port = "", ...addresses] = process.argv.slice(2);
const origin = `http://service.test:${port}`;

async function ask(address: string) {
  const network = { ...systemNetwork, resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }], dial: () => "127.0.0.1" };
  const send = guardedRequesterOn(network, { allowedOrigins: [origin], approvedPrivateOrigin: origin });
  try {
    return (await send({ method: "GET", url: origin, maxResponseBytes: 100, timeoutMs: 5000 })).body;
  } catch (error) {
    return (error as Error).message;
  }
}

function interfacesReadable() {
  try {
    networkInterfaces();
    return true;
  } catch {
    return false;
  }
}

const answer = await ask("10.255.255.254");
const own = await Promise.all(addresses.map(ask));
const seen = answer === "hello" ? systemNetwork.localAddresses() : [];
process.stdout.write(JSON.stringify({ interfacesReadable: interfacesReadable(), answer, own, seen }));
