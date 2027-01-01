import { tokenKeeperOn } from "../../../gateway/src/oauth/renewal.js";
import { createSignInStore } from "../token-store.js";
import { testFolder } from "./folder.js";

const [den = "", mode = ""] = process.argv.slice(2);
const store = createSignInStore(testFolder(den));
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
