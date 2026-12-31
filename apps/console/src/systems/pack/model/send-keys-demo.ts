// Sample send keys for a preview, opened with `?demo=keys` (`empty`, `old` and `notowner` show those states). Kept in memory; development only.
import { V1ClientError } from "@wolfpack/client/browser";
import type { SendKey } from "@wolfpack/protocol";
import type { SendKeysApi } from "../service";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const sample = (id: string, wolf: string, label: string, over: Partial<SendKey> = {}): SendKey => ({
  id,
  wolf,
  label,
  createdAt: hoursAgo(240),
  lastUsedAt: hoursAgo(2),
  waiting: 0,
  ...over,
});

const stores = new Map<string, SendKeysApi>();

function make(scenario: string): SendKeysApi {
  let rows =
    scenario === "empty"
      ? []
      : [
          sample("demo-1", "scout", "Phone action button"),
          sample("demo-2", "scout", "Watch shortcut", { lastUsedAt: hoursAgo(5), waiting: 2 }),
          sample("demo-3", "ranger", "A very long key name that someone typed to see how it wraps", { lastUsedAt: null }),
        ];
  const refuse = () => {
    if (scenario === "old") throw new V1ClientError("not_found", "no route", undefined, undefined, 404);
    if (scenario === "notowner") throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
  };
  return {
    sendKeys: {
      list: async () => {
        refuse();
        return { items: rows, next: null };
      },
      create: async ({ body }) => {
        const made = sample(`demo-${Date.now()}`, body.wolf, body.label, { createdAt: hoursAgo(0), lastUsedAt: null });
        rows = [...rows, made];
        return { ...made, key: "sample-key-not-real-0123456789abcdefghijklmnopqrstuvwxyz" };
      },
      revoke: async ({ path }) => {
        rows = rows.filter((r) => r.id !== path.id);
        return { ok: true };
      },
    },
  };
}

export function demoSendKeys(scenario: string): SendKeysApi {
  const store = stores.get(scenario) ?? make(scenario);
  stores.set(scenario, store);
  return store;
}
