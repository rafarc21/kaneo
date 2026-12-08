import { expect } from "vite-plus/test";
import type { VisibilityWorkspace } from "./create-visibility-workspace";

// Asserts a response body contains none of the fixture's internal markers.
// Fails with the specific marker that leaked, not just "something leaked",
// so a red run points straight at the offending field.
export function expectNoInternal(body: string, ctx: VisibilityWorkspace) {
  for (const marker of ctx.markers) {
    expect(body.includes(marker), `leaked internal marker: ${marker}`).toBe(
      false,
    );
  }
}
