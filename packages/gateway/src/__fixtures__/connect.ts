import { connectServiceOn, type ServiceOptions } from "../client.js";
import { fakeNetwork, KEY } from "../testing/index.js";

export const ALLOW = { rule: { allow: true, definitionHash: "h" }, blocked: [], currentHash: "h" };

export function connect(service: { url: string; origin: string }, options: Partial<ServiceOptions> = {}, network = fakeNetwork()) {
  return connectServiceOn(network, { url: service.url, approvedPrivateOrigin: service.origin, key: KEY, timeoutMs: 3000, ...options });
}
