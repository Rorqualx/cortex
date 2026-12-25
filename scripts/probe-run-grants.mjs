// PROBE SPIKE (throwaway, 2026-12-23) — cbc75d75 Step-Scoped Permission Flows.
// Minimal self-contained implementation of the run-scoped grant store to prove
// the 6 core laws hold before the 06:00 cron writes the real (typed) module.
// Self-contained on purpose: no codebase imports so it runs under plain node.

export function createRunGrantStore(opts = {}) {
  const ttlMs = opts.ttlMs ?? 15 * 60 * 1000;
  const maxRuns = opts.maxRuns ?? 1024;
  const now = opts.now ?? Date.now;
  const runs = new Map();

  function touch(runId) {
    const g = runs.get(runId);
    if (g) {
      runs.delete(runId);
      runs.set(runId, g);
    }
  }

  function sweep(nowMs) {
    for (const [runId, g] of runs) {
      if (g.expiresAt <= nowMs) runs.delete(runId);
    }
  }

  function recordGrant(params) {
    const nowMs = now();
    sweep(nowMs);
    runs.set(params.runId, {
      sessionKey: params.sessionKey,
      patterns: params.patterns.map((p) => ({ pattern: p, createdAt: nowMs })),
      grantedAt: nowMs,
      expiresAt: nowMs + ttlMs,
    });
    touch(params.runId);
    while (runs.size > maxRuns) {
      const oldest = runs.keys().next().value;
      if (oldest === undefined) break;
      runs.delete(oldest);
    }
  }

  function hasGrant(runId, pattern, sessionKey) {
    const nowMs = now();
    sweep(nowMs);
    const g = runs.get(runId);
    if (!g) return false;
    if (g.sessionKey !== sessionKey) return false;
    const hit = g.patterns.some((p) => p.pattern === pattern);
    if (hit) touch(runId);
    return hit;
  }

  function clearRun(runId) {
    runs.delete(runId);
  }

  function reset() {
    runs.clear();
  }

  function size() {
    sweep(now());
    return runs.size;
  }

  return { recordGrant, hasGrant, clearRun, reset, size };
}
