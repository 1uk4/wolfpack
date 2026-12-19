/**
 * What a route handler can reach. It starts minimal and grows as handlers move out of `createHubServer`'s closure.
 * A closure value that handlers change (e.g. `workRevision`) goes in through a box or a method here, never as a copied value.
 */
export interface HubCtx {
  readonly dataDir: string;
}
