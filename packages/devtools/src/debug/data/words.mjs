const WORDS = "amber basin cedar delta ember fjord glade harbor inlet juniper kettle lagoon meadow nickel orchard pebble quarry ridge saddle thicket".split(" ");

export const words = (seed, count) => Array.from({ length: count }, (_, i) => WORDS[(seed * 7 + i * 13 + (i >> 3)) % WORDS.length]).join(" ");

const blocks = new Map();
export function text(seed, bytes) {
  const key = seed % WORDS.length;
  if (!blocks.has(key)) blocks.set(key, `${words(key, 2000)}\n`);
  const block = blocks.get(key);
  return block.repeat(Math.ceil(bytes / block.length)).slice(0, Math.max(1, Math.round(bytes)));
}
