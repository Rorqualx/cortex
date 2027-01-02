// Per-call tool wall-time telemetry (QW-B 2027-01-02, arXiv:2612.50341 §3):
// every executed tool call stamps durationMs on its tool_execution_end event so
// heavy skills/tools can be surfaced for distillation (the 1.29–2.5x legacy-
// skill penalty) and duration priors can be learned (eCtx / recurrence gating).
import { expect, it } from "vitest";
import {
  captureAgentLoop,
  collectEvents,
  config,
  createTurnSequenceStream,
  makeCall,
  makeTool,
  user,
} from "./agent-loop.test-support.js";

type ToolExecutionEndEvent = Extract<
  { type: string; durationMs?: number },
  { type: "tool_execution_end" }
>;

function endEvent(events: Array<{ type: string }>): ToolExecutionEndEvent | undefined {
  return events.find((event) => event.type === "tool_execution_end") as
    | ToolExecutionEndEvent
    | undefined;
}

it("tool_execution_end carries durationMs for executed calls", async () => {
  const executed: string[] = [];
  const tool = makeTool("slow", executed);
  tool.execute = async () => {
    executed.push("slow");
    await new Promise((resolve) => setTimeout(resolve, 25));
    return { content: [{ type: "text", text: "slow result" }] };
  };
  const events = await collectEvents(
    captureAgentLoop(
      [user()],
      { systemPrompt: "", messages: [], tools: [tool] },
      config,
      undefined,
      createTurnSequenceStream([[makeCall("slow")], [{ type: "text", text: "done" }]]),
    ),
  );
  const end = endEvent(events);
  expect(executed).toEqual(["slow"]);
  expect(end).toMatchObject({ toolName: "slow", executionStarted: true, isError: false });
  expect(typeof end?.durationMs).toBe("number");
  expect(end?.durationMs).toBeGreaterThanOrEqual(10);
});

it("tool_execution_end carries durationMs on execution errors too", async () => {
  const executed: string[] = [];
  const tool = makeTool("fails", executed);
  tool.execute = async () => {
    executed.push("fails");
    await new Promise((resolve) => setTimeout(resolve, 15));
    throw new Error("boom");
  };
  const events = await collectEvents(
    captureAgentLoop(
      [user()],
      { systemPrompt: "", messages: [], tools: [tool] },
      config,
      undefined,
      createTurnSequenceStream([[makeCall("fails")], [{ type: "text", text: "done" }]]),
    ),
  );
  const end = endEvent(events);
  expect(executed).toEqual(["fails"]);
  expect(end).toMatchObject({ toolName: "fails", isError: true, executionStarted: true });
  expect(typeof end?.durationMs).toBe("number");
  expect(end?.durationMs).toBeGreaterThanOrEqual(5);
});

it("tool_execution_end omits durationMs when execution never started", async () => {
  const executed: string[] = [];
  const tool = makeTool("never", executed);
  tool.prepareArguments = () => {
    throw new Error("rejected before execution");
  };
  const events = await collectEvents(
    captureAgentLoop(
      [user()],
      { systemPrompt: "", messages: [], tools: [tool] },
      config,
      undefined,
      createTurnSequenceStream([[makeCall("never")], [{ type: "text", text: "done" }]]),
    ),
  );
  const end = endEvent(events);
  expect(executed).toEqual([]);
  expect(end).toMatchObject({ executionStarted: false });
  expect(end).not.toHaveProperty("durationMs");
});
