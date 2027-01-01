import type { DrainRequest, DrainStatus } from "@wolfpack/protocol";
import { getJson, postJson } from "../adapters/socket.js";
import type { RunningWork } from "./updater/fleet-drain.js";

export interface WolfMemo {
  answered?: { at: number; running: false | RunningWork[] };
}

const drainPath = (name: string): string => `/v1/wolves/${encodeURIComponent(name)}/drain`;

export async function runningAt(url: string, name: string, memo: WolfMemo): Promise<false | RunningWork[]> {
  try {
    const b = (await getJson(url, "/v1/wolves", 2000, Infinity, { "x-wolfpack-running": "1" })) as {
      wolves?: { name?: string; status?: string }[];
      running?: RunningWork[];
    };
    const busy = (b.wolves ?? []).some((w) => w.name === name && w.status === "busy");
    const running = busy && (b.running ?? []).map((r) => ({ ...(r.title ? { title: r.title } : {}), ...(r.subagent ? { subagent: true } : {}) }));
    memo.answered = { at: Date.now(), running };
    return running;
  } catch (e) {
    const slow = /timeout|abort/i.test(`${(e as Error).name} ${(e as Error).message}`);
    return slow && memo.answered && Date.now() - memo.answered.at < 30 * 60_000 ? memo.answered.running : false;
  }
}

export async function drainAt(url: string, name: string, request: DrainRequest, memo: WolfMemo): Promise<DrainStatus | "unsupported"> {
  let status: DrainStatus;
  try {
    status = (await postJson(url, drainPath(name), request, 2000, "PUT")) as DrainStatus;
  } catch (e) {
    if (/answered 404/.test((e as Error).message)) return "unsupported";
    throw e;
  }
  if (status.draining) {
    const running = status.waiting.map((w) => ({ ...(w.title ? { title: w.title } : {}), ...(w.subagent ? { subagent: true } : {}) }));
    memo.answered = { at: Date.now(), running: running.length > 0 && running };
  }
  return status;
}

export async function undrainAt(url: string, name: string, id: string): Promise<void> {
  await postJson(url, `${drainPath(name)}?id=${encodeURIComponent(id)}`, {}, 2000, "DELETE");
}
