/** workerd has a global fetch; the undici Agent is a no-op stand-in. */
export const fetch: typeof globalThis.fetch = (...args) =>
  globalThis.fetch(...args);
export class Agent {
  constructor(_options?: unknown) {}
  close(): Promise<void> {
    return Promise.resolve();
  }
}
