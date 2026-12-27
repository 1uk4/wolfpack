// Full work ids (`work-<workspace>-<id>`). Ported from the old console's work-id-link (wolfpack-written); only the id helpers, not the markdown rewriting.
// The id part is 7 random base62 characters, so an all-lowercase-letters one is a word ("work-wolfpack-section"), not an id.

const ID_SOURCE = "work-[a-z0-9][a-z0-9-]{0,38}-[0-9A-Za-z]{7}";
const EXACT = new RegExp(`^${ID_SOURCE}$`);

const looksRandom = (id: string): boolean => !/^[a-z]{7}$/.test(id.slice(id.length - 7));

export const isFullWorkId = (s: string): boolean => EXACT.test(s) && looksRandom(s);
/** `work-wolfpack-cEg92qS` becomes `cEg92qS`. */
export const shortWorkId = (id: string): string => id.slice(id.length - 7);
/** `work-wolfpack-cEg92qS` becomes `wolfpack`. */
export const workIdDomain = (id: string): string => id.slice("work-".length, id.length - 8);
