/** Paseo replacement: observation is pinned to exactly the operation's target. */
export function createSessionResolver(cdp) {
  return async () => cdp.fixedSession();
}
