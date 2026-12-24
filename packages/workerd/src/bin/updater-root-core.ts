// Bundled as updater-root-core.mjs next to workerd.mjs; deploy/update/updater-root.mjs imports it (see deploy/update/setup.sh).
export { main } from "../services/updater/root-oneshot.js";
