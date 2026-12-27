/** Service worker policy: registered in production, removed (with its caches) in development (work-wolfpack-KeuNKns). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyServiceWorkerPolicy } from "./register-sw";

const flush = () => new Promise((r) => setTimeout(r, 0));

function stubs() {
  const log: string[] = [];
  const serviceWorker = {
    register: async (url: string) => {
      log.push(`register ${url}`);
      return {} as ServiceWorkerRegistration;
    },
    getRegistrations: async () =>
      [
        {
          unregister: async () => {
            log.push("unregister");
            return true;
          },
        },
      ] as unknown as ServiceWorkerRegistration[],
  };
  const caches = {
    keys: async () => ["shell-v1"],
    delete: async (k: string) => {
      log.push(`delete ${k}`);
      return true;
    },
  };
  return { log, serviceWorker, caches };
}

describe("applyServiceWorkerPolicy", () => {
  it("registers the worker in production and leaves caches alone", async () => {
    const s = stubs();
    applyServiceWorkerPolicy({ production: true, serviceWorker: s.serviceWorker, caches: s.caches }, { maxEntries: 5, maxAgeDays: 2 });
    await flush();
    assert.deepEqual(s.log, ["register /sw.js?maxEntries=5&maxAgeDays=2"]);
  });

  it("in development unregisters existing workers and deletes their caches, without registering", async () => {
    const s = stubs();
    applyServiceWorkerPolicy({ production: false, serviceWorker: s.serviceWorker, caches: s.caches });
    await flush();
    assert.deepEqual(s.log, ["unregister", "delete shell-v1"]);
  });
});
