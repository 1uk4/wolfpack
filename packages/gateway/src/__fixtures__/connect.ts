import { connectServiceOn, type ServiceOptions } from "../client.js";
import type { Network } from "../network.js";

export const KEY = "test-key-0123456789";

/** A rule check that lets any call through. */
export const ALLOW = { rule: { allow: true, definitionHash: "h" }, blocked: [], currentHash: "h" };

export const fakeNetwork = (address = "10.0.0.5"): Network => ({
  resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }],
  dial: () => "127.0.0.1",
  localAddresses: () => [],
});

export function connect(service: { url: string; origin: string }, options: Partial<ServiceOptions> = {}, network = fakeNetwork()) {
  return connectServiceOn(network, { url: service.url, approvedPrivateOrigin: service.origin, key: KEY, timeoutMs: 3000, ...options });
}
