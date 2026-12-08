import { stubStep } from "./stub.js";

/** Replace the stub with the real step; keep the export name. */
export const verifyStep = stubStep("verify", "F18-2");
