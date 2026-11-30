/** Croner never schedules on Workers; Cron Triggers replace it. */
export class Cron {
  constructor(_pattern?: string, _options?: unknown, _fn?: unknown) {}
  stop(): void {}
  pause(): void {}
  resume(): void {}
}
