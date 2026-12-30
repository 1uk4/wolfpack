import { GatewayError, googleScopesGranted, type StoredSignIn, type TokenStore } from "@wolfpack/gateway";

export function stopOnChangedPermissions(store: TokenStore, issuer: string): TokenStore {
  return {
    read: (connectionId) => store.read(connectionId),
    async locked(connectionId, run) {
      let changed = false;
      const stopped = () => new GatewayError("needs_sign_in", "Google changed this sign-in's permissions; sign in again");
      const result = await store
        .locked(connectionId, (entry) => {
          let before: StoredSignIn | undefined;
          return run({
            read: async () => (before = await entry.read()),
            delete: () => entry.delete(),
            write(signIn) {
              if (before?.session.issuer !== issuer) return entry.write(signIn);
              const renewal = signIn.tokens !== before.tokens;
              if (!renewal) return entry.write(signIn);
              const approved = before.tokens.scopes;
              if (approved && googleScopesGranted(approved, signIn.tokens.scopes)) return entry.write(signIn);
              changed = true;
              const { scopes: _, ...tokens } = signIn.tokens;
              return entry.write({ ...signIn, tokens: { ...tokens, ...(approved ? { scopes: approved } : {}) }, needsSignIn: true });
            },
          });
        })
        .catch((error: unknown) => {
          throw changed ? stopped() : error;
        });
      if (changed) throw stopped();
      return result;
    },
  };
}
