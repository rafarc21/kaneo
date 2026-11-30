/** workerd has a global fetch, so the undici fetch re-exports it. */
export const fetch: typeof globalThis.fetch = (...args) =>
  globalThis.fetch(...args);
/** workerd has a global fetch, but the real Agent carries an SSRF/DNS-pinning
 * connect.lookup that this stub cannot honour. Fail loudly instead of
 * silently dropping the guard. */
export class Agent {
  constructor(_options?: unknown) {
    throw new Error(
      "undici Agent is not supported on the Workers spike: SSRF guard would be dropped",
    );
  }
}
