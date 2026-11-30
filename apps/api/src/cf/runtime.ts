/** True when the app runs inside workerd rather than the Node entry. */
export function isCfRuntime(): boolean {
  return process.env.KANEO_CF_RUNTIME === "1";
}
