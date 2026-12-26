import { keyUsesFileFor } from "@wolfpack/client/node";

/** The pack-wide key ticks live next to the hub's own data (hubd's stt reads the same file per mint). */
export const hubKeyUsesFile = (dataDir: string): string => keyUsesFileFor(`${dataDir}/keys`);
