import { INSTALL_LOCK } from "./layout.js";
import { Refusal, type Sys } from "./sys.js";

export async function lockInstaller(sys: Sys): Promise<() => void> {
  sys.create(INSTALL_LOCK, 0o600);
  const file = sys.stat(INSTALL_LOCK);
  if (file?.kind !== "file" || file.uid !== 0 || file.mode & 0o077) {
    throw new Refusal(`The installer's lock (${INSTALL_LOCK}) is not a file of root's that is closed to others, so nothing was changed.`);
  }
  const lock = await sys.lock(INSTALL_LOCK, 1);
  if (lock === "busy") throw new Refusal("Another run of this installer is still going.");
  if (lock === "failed") throw new Refusal(`The installer's lock (${INSTALL_LOCK}) could not be taken, so nothing was changed.`);
  return lock;
}
