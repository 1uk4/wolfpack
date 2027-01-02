// Made-up words picked by position, so the same input always builds the same text.
const WORDS = "amber basin cedar delta ember fjord glade harbor inlet juniper kettle lagoon meadow nickel orchard pebble quarry ridge saddle thicket".split(" ");

export const words = (seed, count) => Array.from({ length: count }, (_, i) => WORDS[(seed * 7 + i * 13 + (i >> 3)) % WORDS.length]).join(" ");
