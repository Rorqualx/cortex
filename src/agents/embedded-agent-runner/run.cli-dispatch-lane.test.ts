// Proves opted-in CLI-backend dispatch executes inside embedded lane
// admission: the dispatch decision and the CLI run must happen within the
// enqueued global-lane task, not before it, so dispatched runs obey the same
// lifecycle, placement, and concurrency gates as native embedded runs.
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "../../config/runtime-snapshot.js";
import { upsertSessionEntryCore } from "../../config/sessions/session-accessor.js";
import type { InternalSessionEntry } from "../../config/sessions/types.js";
import type { CommandQueueEnqueueFn } from "../../process/command-queue.types.js";
import { useSessionStoreTempDirs } from "../../test-utils/session-state-cleanup.js";
import { createTestAdmittedRunContext } from "../admitted-run-context.test-support.js";
import type { EmbeddedAgentRunResult } from "./types.js";

const runEmbeddedAgentViaCliBackendIfEligible = vi.hoisted(() => vi.fn());
vi.mock("./cli-backend-dispatch.js", () => ({
  runEmbeddedAgentViaCliBackendIfEligible,
}));

type EnqueueCommandInLaneFn =
  (typeof import("../../process/command-queue.js"))["enqueueCommandInLane"];

// Records the lane name of every command-queue admission while delegating to
// the real queue, so lane-scoping assertions observe production admission.
const queueSpy = vi.hoisted(() => {
  const state: { actual: EnqueueCommandInLaneFn | undefined; lanes: string[] } = {
    actual: undefined,
    lanes: [],
  };
  const enqueueCommandInLane = vi.fn(async (lane: string, task: unknown, opts: unknown) => {
    state.lanes.push(lane);
    // SAFETY: passthrough to the real queue; casts restore the erased generic signature.
    return state.actual!(lane, task as never, opts as never) as unknown;
  });
  return { enqueueCommandInLane, state };
});
vi.mock("../../process/command-queue.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../process/command-queue.js")>();
  queueSpy.state.actual = actual.enqueueCommandInLane;
  return { ...actual, enqueueCommandInLane: queueSpy.enqueueCommandInLane };
});

import { runEmbeddedAgent } from "./run.js";

const tempRoot = useSessionStoreTempDirs(afterAll, "cli-dispatch-lane-").make();

const dispatchResult: EmbeddedAgentRunResult = {
  payloads: [{ text: "dispatched" }],
  meta: {
    durationMs: 1,
    agentMeta: { usage: {} },
  },
} as unknown as EmbeddedAgentRunResult;

function laneRunParams() {
  return {
    admittedRunContext: createTestAdmittedRunContext("run-cli-dispatch-lane-test"),
    sessionId: "recall-lane-session",
    sessionKey: "agent:main:recall-lane-test",
    agentId: "main",
    sessionTarget: {
      agentId: "main",
      sessionId: "recall-lane-session",
      sessionKey: "agent:main:recall-lane-test",
      storePath: join(tempRoot, "sessions.json"),
    },
    sessionFile: join(tempRoot, "session.jsonl"),
    workspaceDir: join(tempRoot, "workspace"),
    prompt: "recall prompt",
    provider: "claude-cli",
    model: "claude-opus-4-8",
    timeoutMs: 5_000,
    runId: "run-cli-dispatch-lane-test",
    config: {},
    cliBackendDispatch: "subscription-auth" as const,
  };
}

describe("runEmbeddedAgent CLI dispatch lane admission", () => {
  beforeEach(() => {
    runEmbeddedAgentViaCliBackendIfEligible.mockReset();
    // Preserves the passthrough implementation while clearing recorded lanes.
    queueSpy.enqueueCommandInLane.mockClear();
    queueSpy.state.lanes.length = 0;
  });

  it("resolves and executes CLI dispatch inside the global-lane task", async () => {
    const order: string[] = [];
    runEmbeddedAgentViaCliBackendIfEligible.mockImplementation(async () => {
      order.push("dispatch-run");
      return dispatchResult;
    });
    // The custom enqueue hook stands in for both the session and the global
    // lane, so a compliant run enters it twice before dispatching.
    const enqueue: CommandQueueEnqueueFn = async (task) => {
      order.push("global-lane-enter");
      const result = await task();
      order.push("global-lane-exit");
      return result;
    };

    const params = laneRunParams();
    setRuntimeConfigSnapshot(params.config);
    onTestFinished(clearRuntimeConfigSnapshot);
    const sessionEntry: InternalSessionEntry = {
      sessionId: params.sessionId,
      updatedAt: 1,
      lifecycleRevision: "cli-dispatch-lifecycle",
    };
    await upsertSessionEntryCore(params.sessionTarget, sessionEntry);
    const result = await runEmbeddedAgent({ ...params, enqueue });

    expect(result.payloads?.[0]?.text).toBe("dispatched");
    // Both lane admissions (session, then global) must fully wrap the
    // dispatch decision and execution.
    expect(order).toEqual([
      "global-lane-enter",
      "global-lane-enter",
      "dispatch-run",
      "global-lane-exit",
      "global-lane-exit",
    ]);
    expect(runEmbeddedAgentViaCliBackendIfEligible).toHaveBeenCalledTimes(1);
    expect(runEmbeddedAgentViaCliBackendIfEligible.mock.calls[0]?.[0].sessionTarget).toMatchObject({
      ...params.sessionTarget,
      expectedWriterRunId: params.runId,
      expectedLifecycleRevision: sessionEntry.lifecycleRevision,
    });
  });

  it("scopes native subagent lane admission to the spawning parent", async () => {
    // Regression: the raw "subagent" lane from the native spawn launch request
    // used to reach resolveGlobalLane without identity context and reject with
    // "Subagent command lane requires a parent or current session identity"
    // before any lane admission — the child never ran. The scoped lane must
    // carry the parent (spawnedBy) so children share the parent's budget.
    const params = laneRunParams();
    setRuntimeConfigSnapshot(params.config);
    onTestFinished(clearRuntimeConfigSnapshot);
    await upsertSessionEntryCore(params.sessionTarget, {
      sessionId: params.sessionId,
      updatedAt: 1,
      lifecycleRevision: "cli-dispatch-lifecycle",
    });

    const outcome = await runEmbeddedAgent({
      ...params,
      lane: "subagent",
      spawnedBy: "agent:main:parent",
    }).then(
      () => "resolved",
      (error: unknown) => `rejected: ${String(error)}`,
    );

    // Admission runs through both lanes — the session lane first, then the
    // scoped subagent lane owned by the spawning parent.
    const sessionLane = queueSpy.state.lanes.indexOf("session:agent:main:recall-lane-test");
    const scopedLane = queueSpy.state.lanes.indexOf("subagent:agent:main:parent");
    expect(sessionLane).toBeGreaterThanOrEqual(0);
    expect(scopedLane).toBeGreaterThan(sessionLane);
    // The identity guard must not fire for a run carrying a session identity.
    expect(outcome).not.toContain("requires a parent or current session identity");
  });

  it("falls back to the run's own session key when no parent identity exists", async () => {
    // Orphan-shaped runs (no spawnedBy) still admit: the session key owns the
    // scoped subagent lane.
    const params = laneRunParams();
    setRuntimeConfigSnapshot(params.config);
    onTestFinished(clearRuntimeConfigSnapshot);
    await upsertSessionEntryCore(params.sessionTarget, {
      sessionId: params.sessionId,
      updatedAt: 1,
      lifecycleRevision: "cli-dispatch-lifecycle",
    });

    const outcome = await runEmbeddedAgent({
      ...params,
      lane: "subagent",
    }).then(
      () => "resolved",
      (error: unknown) => `rejected: ${String(error)}`,
    );

    expect(queueSpy.state.lanes).toContain("subagent:agent:main:recall-lane-test");
    expect(outcome).not.toContain("requires a parent or current session identity");
  });
});
