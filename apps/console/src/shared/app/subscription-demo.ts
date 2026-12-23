/**
 * Dev-only aid for checking the per-component update modes: localStorage "wolfpack.dev.subscriptionDemo" = 1 makes subscription.get answer a
 * fixture for every machine (mode button; console auto, hubd button, workerd off, wolfd button) and subscription.set update it in memory
 * (a reload resets it). Nothing is sent to the hub. Inert in production builds (`next dev` counts as dev: NODE_ENV is "development").
 */
export const SUBSCRIPTION_DEMO_KEY = "wolfpack.dev.subscriptionDemo";

type Mode = "off" | "button" | "auto";
export interface DemoSubscription {
  channel: "stable" | "main";
  mode: Mode;
  components: Record<string, Mode>;
}

export function subscriptionDemoOn(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  try {
    return globalThis.localStorage?.getItem(SUBSCRIPTION_DEMO_KEY) === "1";
  } catch {
    return false;
  }
}

const store = new Map<string, DemoSubscription>();

export function demoSubscription(machine: string): DemoSubscription {
  return store.get(machine) ?? { channel: "stable", mode: "button", components: { console: "auto", hubd: "button", workerd: "off", wolfd: "button" } };
}

export function saveDemoSubscription(machine: string, next: { channel: "stable" | "main"; mode: Mode; components?: Record<string, Mode> }): DemoSubscription {
  // Like the machine: a save without components keeps the saved ones.
  const saved = { ...next, components: next.components ?? demoSubscription(machine).components };
  store.set(machine, saved);
  return saved;
}
