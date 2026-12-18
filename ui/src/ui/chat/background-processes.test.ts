// Control UI tests cover background process indicator behavior.
import { describe, expect, it } from "vitest";
import {
  normalizeChatBackgroundProcesses,
  runningChatBackgroundProcesses,
  type ChatBackgroundProcess,
} from "./background-processes.ts";

function process(overrides: Partial<ChatBackgroundProcess> = {}): Record<string, unknown> {
  return {
    processId: "proc-1",
    instanceId: "inst-1",
    name: "pnpm build",
    status: "running",
    startedAt: 1_000,
    tail: "",
    truncated: false,
    canStop: true,
    ...overrides,
  };
}

describe("normalizeChatBackgroundProcesses", () => {
  it("keeps valid rows and trims names", () => {
    const rows = normalizeChatBackgroundProcesses({
      sessionId: "s1",
      truncated: false,
      processes: [
        process({ name: "  pnpm build  " }),
        process({ processId: "proc-2", name: "dev server" }),
      ],
    });
    expect(rows).toEqual([
      {
        processId: "proc-1",
        instanceId: "inst-1",
        name: "pnpm build",
        status: "running",
        startedAt: 1_000,
      },
      {
        processId: "proc-2",
        instanceId: "inst-1",
        name: "dev server",
        status: "running",
        startedAt: 1_000,
      },
    ]);
  });

  it("drops rows missing identity or with unknown status", () => {
    const rows = normalizeChatBackgroundProcesses({
      sessionId: "s1",
      truncated: false,
      processes: [
        process({ processId: "" }),
        process({ instanceId: "" }),
        process({ status: "queued" }),
        process({ startedAt: Number.NaN }),
        process({ status: "killed" }),
      ],
    });
    // The killed row survives: finished statuses are valid, only identity
    // and numeric sanity gate inclusion.
    expect(rows).toHaveLength(1);
    expect(rows?.[0]?.status).toBe("killed");
  });

  it("returns null for malformed payloads", () => {
    expect(normalizeChatBackgroundProcesses(null)).toBeNull();
    expect(normalizeChatBackgroundProcesses("nope")).toBeNull();
    expect(normalizeChatBackgroundProcesses({ processes: "nope" })).toBeNull();
    expect(normalizeChatBackgroundProcesses({})).toBeNull();
  });
});

describe("runningChatBackgroundProcesses", () => {
  it("filters to running rows only", () => {
    const rows = normalizeChatBackgroundProcesses({
      sessionId: "s1",
      truncated: false,
      processes: [
        process({ processId: "a" }),
        process({ processId: "b", status: "completed" }),
        process({ processId: "c", status: "running" }),
      ],
    });
    expect(runningChatBackgroundProcesses(rows).map((row) => row.processId)).toEqual(["a", "c"]);
  });

  it("treats unknown snapshots as empty", () => {
    expect(runningChatBackgroundProcesses(null)).toEqual([]);
    expect(runningChatBackgroundProcesses(undefined)).toEqual([]);
  });
});
