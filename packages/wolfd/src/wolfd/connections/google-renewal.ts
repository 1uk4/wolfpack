import { GatewayError, googleScopesGranted, type StoredSignIn, type TokenStore } from "@wolfpack/gateway";

export function stopOnChangedPermissions(store: TokenStore, issuer: string): TokenStore {
  const stoppedIds = new Set<string>();
  const marked = (connectionId: string, signIn: StoredSignIn | undefined) =>
    signIn && stoppedIds.has(connectionId) ? { ...signIn, needsSignIn: true } : signIn;
  const saveMark = (connectionId: string) =>
    store
      .locked(connectionId, async (entry) => {
        const held = await entry.read();
        if (held && !held.needsSignIn && stoppedIds.has(connectionId)) await entry.write({ ...held, needsSignIn: true });
      })
      .catch(() => {});

  return {
    async read(connectionId) {
      if (stoppedIds.has(connectionId)) await saveMark(connectionId);
      return marked(connectionId, await store.read(connectionId));
    },
    async locked(connectionId, run) {
      let changed = false;
      const stopped = () => new GatewayError("needs_sign_in", "Google changed this sign-in's permissions; sign in again");
      const result = await store
        .locked(connectionId, (entry) => {
          let before: StoredSignIn | undefined;
          return run({
            read: async () => marked(connectionId, (before = await entry.read())),
            async delete() {
              await entry.delete();
              stoppedIds.delete(connectionId);
            },
            async write(signIn) {
              if (!before) {
                await entry.write(signIn);
                return void stoppedIds.delete(connectionId);
              }
              const renewal = signIn.tokens !== before.tokens;
              if (before.session.issuer !== issuer || !renewal) return entry.write(signIn);
              const approved = before.tokens.scopes;
              if (approved && googleScopesGranted(approved, signIn.tokens.scopes)) return entry.write(signIn);
              changed = true;
              stoppedIds.add(connectionId);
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
