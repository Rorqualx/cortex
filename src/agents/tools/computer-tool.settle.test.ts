import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSolidPngBuffer } from "../../plugin-sdk/test-helpers/image-fixtures.js";
import type { ComputerActResult } from "../../plugins/computer-use-contract.js";
import {
  SCREEN_SETTLE_POLL_INTERVAL_MS,
  type ComputerToolTransport,
} from "./computer-tool-shared.js";
import {
  createVisionComputerTool,
  readFrameId,
  resetComputerToolMocks,
  sleepMock,
  v2Descriptor,
} from "./computer-tool.test-helpers.js";

const actionResult: ComputerActResult = {
  ok: true,
  effect: "confirmed",
  details: { route: "accessibility_action", deliveryMode: "background", evidence: "verified" },
};

const RED = createSolidPngBuffer(4, 4, { r: 255, g: 0, b: 0 }).toString("base64");
const GREEN = createSolidPngBuffer(4, 4, { r: 0, g: 255, b: 0 }).toString("base64");
const BLUE = createSolidPngBuffer(4, 4, { r: 0, g: 0, b: 255 }).toString("base64");

/**
 * Transport fixture whose screen.snapshot responses follow a scripted base64
 * sequence (last entry repeats once the script is exhausted) and whose
 * computer.act mutations confirm without an inline observation, so every
 * mutation lands on the post-action screenshot path.
 */
function createSettlingTool(payloads: string[]) {
  let snapshotCalls = 0;
  const computerUse = v2Descriptor(["screenshot", "left_click"]);
  const invoke = vi.fn<ComputerToolTransport["invoke"]>(async (request) => {
    if (request.command === "screen.snapshot") {
      const base64 = payloads[Math.min(snapshotCalls, payloads.length - 1)];
      snapshotCalls += 1;
      return {
        format: "png",
        base64,
        displayFrameId: `display-frame-${snapshotCalls}`,
        width: 4,
        height: 4,
        screenIndex: 0,
      };
    }
    if (request.command === "computer.act") {
      return actionResult;
    }
    throw new Error(`unexpected command: ${String(request.command)}`);
  });
  const tool = createVisionComputerTool({
    idempotencyScope: "run-1",
    transport: {
      computerUse,
      resolveNode: async () => ({ nodeId: "desktop-1", computerUse }),
      invoke,
    },
  });
  const observe = () => tool.execute("observe", { action: "screenshot" });
  const click = (frameId: string, signal?: AbortSignal) =>
    tool.execute("click", { action: "left_click", coordinate: [1, 1], frameId }, signal);
  return { tool, invoke, observe, click, snapshotCalls: () => snapshotCalls };
}

function imageBlocks(result: { content: Array<{ type: string; data?: string }> }) {
  return result.content.filter((block) => block.type === "image");
}

describe("computer post-action screenshot stabilization", () => {
  beforeEach(() => {
    resetComputerToolMocks();
    sleepMock.mockReset().mockResolvedValue(undefined);
  });

  it("waits for the visual delta to settle before delivering the post-action screenshot", async () => {
    // Sequence after the initial observation: GREEN (still animating), BLUE
    // (changed again), BLUE (stable) — the delivered frame must be the settled
    // BLUE capture, not the first post-action GREEN one.
    const fixture = createSettlingTool([RED, GREEN, BLUE]);
    const observation = await fixture.observe();
    expect(fixture.snapshotCalls()).toBe(1); // direct observations never settle-poll
    const settledFrame = imageBlocks(observation);
    expect(settledFrame).toHaveLength(1);

    const result = await fixture.click(readFrameId(observation));
    expect(imageBlocks(result)).toHaveLength(1);
    expect(imageBlocks(result)[0]?.data).toBe(BLUE);
    expect(fixture.snapshotCalls()).toBe(4); // observe + initial + two polls
    expect(sleepMock).toHaveBeenCalledWith(SCREEN_SETTLE_POLL_INTERVAL_MS, undefined);
  });

  it("returns the newest frame when the screen keeps changing up to the poll ceiling", async () => {
    // Every capture is a distinct frame, so the loop must stop at the poll cap
    // (not hang) and deliver the most recent capture.
    const payloads = Array.from({ length: 16 }, (_unused, index) =>
      createSolidPngBuffer(4, 4, { r: index, g: 96, b: 160 }).toString("base64"),
    );
    const fixture = createSettlingTool(payloads);
    const observation = await fixture.observe();

    const result = await fixture.click(readFrameId(observation));
    // observe (1) + initial post-action capture (1) + MAX_SCREEN_SETTLE_POLLS (10)
    expect(fixture.snapshotCalls()).toBe(12);
    expect(imageBlocks(result)).toHaveLength(1);
    expect(imageBlocks(result)[0]?.data).toBe(payloads[11]);
  });
});
