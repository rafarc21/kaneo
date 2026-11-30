/** Croner never schedules on Workers; Cron Triggers replace it. */
export class Cron {
  constructor(_pattern?: string, _options?: unknown, _fn?: unknown) {}
  stop(): void {}
  pause(): void {}
  resume(): void {}
  // plugin-jobs.ts calls nextRun; the Worker never schedules.
  nextRun(_after?: Date): Date | null {
    return null;
  }
}
