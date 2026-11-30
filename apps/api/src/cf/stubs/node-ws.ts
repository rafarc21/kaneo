/**
 * The spike serves HTTP only: WebSockets need Durable Objects, which this
 * throwaway port does not wire up yet. Upgrade routes answer 501.
 */
export function createNodeWebSocket(): {
  upgradeWebSocket: (
    createEvents: unknown,
  ) => (c: { text: (body: string, status: 501) => Response }) => Response;
  injectWebSocket: (server: unknown) => void;
} {
  return {
    upgradeWebSocket: () => (c) =>
      c.text("WebSockets are not available in the Workers spike", 501),
    injectWebSocket: () => {},
  };
}
