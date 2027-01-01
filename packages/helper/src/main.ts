import { gatewayBackend } from "./gateway-backend.js";
import { run } from "./run.js";

await run(process.argv.slice(2), gatewayBackend());
