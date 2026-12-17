import type { MainSessionRecoveryPendingTarget } from "./main-session-recovery-store.js";

/** Startup recovery owns exact-row recovery; releasing a lifecycle admission schedules nothing. */
export function scheduleMainSessionRecoveryPendingTarget(
  _target: MainSessionRecoveryPendingTarget | undefined,
): void {}
