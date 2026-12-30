import { tokenKeeperOn } from "../../../../../gateway/dist/oauth/renewal.js";

// Run by node alone, which cannot load the store's source: the built one is used.
const built = new URL("../../../../dist/wolfd/connections/token-store.js", import.meta.url).href;
const { createSignInStore } = (await import(built)) as typeof import("../token-store.js");

const [den = "", mode = ""] = process.argv.slice(2);
const store = createSignInStore(den);
const network = { resolve: async () => [{ address: "10.0.0.5", family: 4 }], dial: () => "127.0.0.1", localAddresses: () => [] };
const tell = (message: string) => process.send?.(message);

process.once("message", () => {
  if (mode === "hold")
    void store.locked("cn-a", async () => {
      tell("held");
      await new Promise(() => {});
    });
  else
    void tokenKeeperOn(network, store)
      .accessToken("cn-a")
      .then(tell, (e: Error) => tell(`failed: ${e.message}`))
      .finally(() => process.disconnect());
});
tell("ready");
