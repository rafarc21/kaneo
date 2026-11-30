/** No-op Sentry: @sentry/node needs Node internals workerd does not have. */
export function init(): void {}
export function captureException(): void {}
export function captureCheckIn(): string {
  return "";
}
export function addBreadcrumb(): void {}
export function setUser(): void {}
export function setTag(): void {}
export function withIsolationScope<T>(fn: (scope: unknown) => T): T {
  return fn({});
}
export function httpIntegration(): Record<string, never> {
  return {};
}
export function nativeNodeFetchIntegration(): Record<string, never> {
  return {};
}
