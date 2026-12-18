// Control UI tests cover build chat items behavior.
import { describe, expect, it } from "vitest";
import type { MessageGroup, SessionBranchPoint } from "../types/chat-types.ts";
import { buildChatItems, type BuildChatItemsProps } from "./build-chat-items.ts";

const SENDER_METADATA_BLOCK =
  'Sender (untrusted metadata):\n```json\n{"label":"openclaw-control-ui","id":"openclaw-control-ui"}\n```';

function createProps(overrides: Partial<BuildChatItemsProps> = {}): BuildChatItemsProps {
  return {
    sessionKey: "main",
    messages: [],
    toolMessages: [],
    streamSegments: [],
    stream: null,
    streamStartedAt: null,
    showToolCalls: true,
    ...overrides,
  };
}

function messageGroups(props: Partial<BuildChatItemsProps>): MessageGroup[] {
  return buildChatItems(createProps(props)).filter((item) => item.kind === "group");
}

function firstMessageContent(group: MessageGroup): unknown[] {
  const message = group.messages[0]?.message as { content?: unknown };
  return Array.isArray(message.content) ? message.content : [];
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a non-array record");
  }
  return value as Record<string, unknown>;
}

function requireGroup(value: unknown): MessageGroup {
  const record = requireRecord(value);
  expect(record.kind).toBe("group");
  return value as MessageGroup;
}

function messageRecord(group: MessageGroup, index = 0): Record<string, unknown> {
  return requireRecord(group.messages[index]?.message);
}

describe("buildChatItems", () => {
  it("keeps consecutive user messages from different senders in separate groups", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "user",
          content: "first",
          senderLabel: "Iris",
          timestamp: 1000,
        },
        {
          role: "user",
          content: "second",
          senderLabel: "Joaquin De Rojas",
          timestamp: 1001,
        },
      ],
    });

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.senderLabel)).toEqual(["Iris", "Joaquin De Rojas"]);
  });

  it("keeps differently cased user roles in one group", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "user",
          content: "first",
          timestamp: 1000,
        },
        {
          role: "User",
          content: "second",
          timestamp: 1001,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.role).toBe("user");
    expect(groups[0]!.messages).toHaveLength(2);
  });

  it("keeps forwarded assistant display messages separate from local assistant replies", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "assistant",
          content: "local reply",
          timestamp: 1000,
        },
        {
          role: "assistant",
          content: "forwarded report",
          senderLabel: "Forwarded from main",
          timestamp: 1001,
        },
      ],
    });

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.senderLabel)).toEqual([null, "Forwarded from main"]);
  });

  it("keeps empty forwarded assistant display groups", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "" }],
          senderLabel: "Forwarded from main",
          timestamp: 1000,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.role).toBe("assistant");
    expect(groups[0]!.senderLabel).toBe("Forwarded from main");
    expect(groups[0]!.messages).toHaveLength(1);
  });

  it("collapses consecutive duplicate text messages into one rendered item with a count", () => {
    const groups = messageGroups({
      messages: [
        { role: "assistant", content: [{ type: "text", text: "Same update" }], timestamp: 1 },
        { role: "assistant", content: [{ type: "text", text: "Same update" }], timestamp: 2 },
        { role: "assistant", content: [{ type: "text", text: "Same update" }], timestamp: 3 },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.messages).toHaveLength(1);
    expect(groups[0]!.messages[0]!.duplicateCount).toBe(3);
  });

  it("suppresses assistant HEARTBEAT_OK acknowledgements before rendering history", () => {
    const groups = messageGroups({
      messages: [
        { role: "assistant", content: [{ type: "text", text: "HEARTBEAT_OK" }], timestamp: 1 },
        { role: "assistant", content: "HEARTBEAT_OK", timestamp: 2 },
        { role: "user", content: [{ type: "text", text: "HEARTBEAT_OK" }], timestamp: 3 },
        { role: "assistant", content: [{ type: "text", text: "Visible reply" }], timestamp: 4 },
      ],
    });

    expect(groups).toHaveLength(2);
    expect(groups[0]!.role).toBe("user");
    expect(groups[1]!.role).toBe("assistant");
    expect(messageRecord(groups[1]!).content).toStrictEqual([
      { type: "text", text: "Visible reply" },
    ]);
  });

  it("suppresses assistant HEARTBEAT_OK acknowledgements that carry hidden thinking blocks", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Checking scheduled work." },
            {
              type: "text",
              text: "HEARTBEAT_OK",
              textSignature: JSON.stringify({ v: 1, phase: "final_answer" }),
            },
          ],
          timestamp: 1,
        },
        {
          role: "assistant",
          content: [
            { id: "rs_1", type: "reasoning" },
            { type: "text", text: "HEARTBEAT_OK" },
          ],
          timestamp: 2,
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Useful hidden reasoning." },
            { type: "text", text: "Visible reply" },
          ],
          timestamp: 3,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.messages).toHaveLength(1);
    expect(messageRecord(groups[0]!).content).toStrictEqual([
      { type: "thinking", thinking: "Useful hidden reasoning." },
      { type: "text", text: "Visible reply" },
    ]);
  });

  it("keeps HEARTBEAT_OK turns that carry visible non-text content", () => {
    const canvasBlock = createAssistantCanvasBlock({ suffix: "heartbeat_visible_content" });
    const groups = messageGroups({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "HEARTBEAT_OK" }, canvasBlock],
          timestamp: 1,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.messages).toHaveLength(1);
    expect(canvasBlocksIn(groups[0]!)).toHaveLength(1);
  });

  it("suppresses active HEARTBEAT_OK streams before rendering", () => {
    const items = buildChatItems(
      createProps({
        stream: "HEARTBEAT_OK",
        streamStartedAt: 1,
      }),
    );

    expect(items).toStrictEqual([]);
  });

  it("suppresses active sender metadata streams before rendering", () => {
    const items = buildChatItems(
      createProps({
        stream: SENDER_METADATA_BLOCK,
        streamStartedAt: 1,
      }),
    );

    expect(items).toStrictEqual([]);
  });

  it("strips sender metadata from active stream text that has visible content", () => {
    const items = buildChatItems(
      createProps({
        stream: `${SENDER_METADATA_BLOCK}\n\nVisible reply`,
        streamStartedAt: 1,
      }),
    );

    expect(items).toEqual([
      {
        kind: "stream",
        key: "stream:main:1",
        text: "Visible reply",
        startedAt: 1,
        isStreaming: true,
      },
    ]);
  });

  it("deduplicates accumulated stream snapshots around tool cards", () => {
    const items = buildChatItems(
      createProps({
        streamSegments: [
          { text: "First thought.", ts: 1 },
          { text: "First thought. After tool.", ts: 3 },
        ],
        toolMessages: [
          { role: "toolResult", content: "Tool one", timestamp: 2 },
          { role: "toolResult", content: "Tool two", timestamp: 4 },
        ],
        stream: "First thought. After tool. Final sentence.",
        streamStartedAt: 5,
      }),
    );

    expect(items.filter((item) => item.kind === "stream")).toMatchObject([
      { text: "First thought." },
      { text: "After tool." },
      { text: "Final sentence." },
    ]);
  });

  it("drops a lingering segment that matches an earlier (non-final) turn message", () => {
    // A multi-step turn: the pre-tool burst persists in the FIRST assistant
    // message, the post-tool reply in the second. The committed segment for the
    // pre-tool burst must not survive as a near-duplicate of the first message
    // just because it isn't a prefix of the last one.
    const items = buildChatItems(
      createProps({
        messages: [
          { role: "user", content: "do it", timestamp: 1 },
          {
            role: "assistant",
            content: [{ type: "text", text: "Got it. Let me build it." }],
            timestamp: 2,
          },
          {
            role: "assistant",
            content: [{ type: "text", text: "Cron job created. Done." }],
            timestamp: 4,
          },
        ],
        streamSegments: [{ text: "Got it. Let me build it.", ts: 3 }],
      }),
    );

    expect(items.some((item) => item.kind === "stream")).toBe(false);
  });

  it("keeps a stream segment that no turn message contains yet", () => {
    // Mid-run: the burst is streamed but not yet persisted, so it must remain.
    const items = buildChatItems(
      createProps({
        messages: [{ role: "user", content: "do it", timestamp: 1 }],
        streamSegments: [{ text: "Working on it.", ts: 2 }],
      }),
    );

    expect(items.some((item) => item.kind === "stream" && item.text === "Working on it.")).toBe(
      true,
    );
  });

  it("suppresses metadata-only history messages before grouping", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "user",
          content: SENDER_METADATA_BLOCK,
          senderLabel: "openclaw-control-ui",
          timestamp: 1,
        },
      ],
    });

    expect(groups).toStrictEqual([]);
  });

  it("renders the full history with no hidden-count notice by default", () => {
    const items = buildChatItems(
      createProps({
        messages: Array.from({ length: 105 }, (_, index) => ({
          role: index % 2 === 0 ? "user" : "assistant",
          content: `message ${index}`,
          timestamp: index,
        })),
      }),
    );

    const groups = items.filter((item) => item.kind === "group");

    expect(groups).toHaveLength(105);
    expect(messageRecord(groups[0]!).content).toBe("message 0");
    expect(messageRecord(groups[groups.length - 1]!).content).toBe("message 104");
    expect(
      groups.some((group) =>
        String(messageRecord(requireGroup(group)).content).startsWith("Showing last"),
      ),
    ).toBe(false);
  });

  it("honors a smaller history render window and preserves the hidden-count notice", () => {
    const items = buildChatItems(
      createProps({
        historyRenderLimit: 30,
        messages: Array.from({ length: 105 }, (_, index) => ({
          role: index % 2 === 0 ? "user" : "assistant",
          content: `message ${index}`,
          timestamp: index,
        })),
      }),
    );

    const groups = items.filter((item) => item.kind === "group");

    const noticeGroup = requireGroup(items[0]);
    expect(messageRecord(noticeGroup).content).toBe("Showing last 30 messages (75 hidden).");
    expect(groups).toHaveLength(31);
    expect(messageRecord(groups[1]!).content).toBe("message 75");
    expect(messageRecord(groups[groups.length - 1]!).content).toBe("message 104");
  });

  it("renders large tool-result history fully with no render budget", () => {
    const largeOutput = "x".repeat(100_000);
    const items = buildChatItems(
      createProps({
        messages: Array.from({ length: 6 }, (_, index) => ({
          role: "assistant",
          content: [
            {
              type: "tool_result",
              tool_use_id: `tool-${index}`,
              content: largeOutput,
            },
          ],
          timestamp: index,
        })),
      }),
    );

    const groups = items.filter((item) => item.kind === "group");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.messages).toHaveLength(6);
    expect(messageRecord(groups[0]!, 0).timestamp).toBe(0);
    expect(messageRecord(groups[0]!, 5).timestamp).toBe(5);
  });

  it("does not crash when history contains malformed entries", () => {
    const items = buildChatItems(
      createProps({
        messages: [
          null,
          undefined,
          {
            role: "assistant",
            content: "still visible",
            timestamp: 1,
          },
        ],
      }),
    );

    const groups = items.filter((item) => item.kind === "group");
    expect(groups).toHaveLength(1);
    expect(messageRecord(groups[0]!).content).toBe("still visible");
  });

  it("does not collapse duplicate text messages separated by another message", () => {
    const groups = messageGroups({
      messages: [
        { role: "assistant", content: [{ type: "text", text: "same" }], timestamp: 1 },
        { role: "user", content: [{ type: "text", text: "break" }], timestamp: 2 },
        { role: "assistant", content: [{ type: "text", text: "same" }], timestamp: 3 },
      ],
    });

    expect(groups).toHaveLength(3);
    expect(groups[0]!.messages[0]!.duplicateCount).toBeUndefined();
    expect(groups[2]!.messages[0]!.duplicateCount).toBeUndefined();
  });

  it("does not collapse messages that carry canvas previews", () => {
    const canvasBlock = createAssistantCanvasBlock({ suffix: "duplicate_guard" });
    const groups = messageGroups({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "preview" }, canvasBlock],
          timestamp: 1,
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "preview" }, canvasBlock],
          timestamp: 2,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.messages).toHaveLength(2);
    expect(groups[0]!.messages[0]!.duplicateCount).toBeUndefined();
  });

  it("orders live tool messages before newer history messages", () => {
    const groups = messageGroups({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "Newer history reply." }],
          timestamp: 2_000,
        },
      ],
      toolMessages: [
        {
          role: "tool",
          toolCallId: "call-older-tool",
          toolName: "shell",
          content: "Older live tool output.",
          timestamp: 1_000,
        },
      ],
    });

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.role)).toEqual(["tool", "assistant"]);
    expect(messageRecord(groups[0]!).content).toBe("Older live tool output.");
    expect(messageRecord(groups[1]!).content).toStrictEqual([
      { type: "text", text: "Newer history reply." },
    ]);
  });

  it("orders completed stream segments before newer history messages", () => {
    const items = buildChatItems(
      createProps({
        messages: [
          {
            role: "assistant",
            content: [{ type: "text", text: "Newer history reply." }],
            timestamp: 2_000,
          },
        ],
        streamSegments: [{ text: "Older streamed output.", ts: 1_000 }],
      }),
    );

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "stream",
      text: "Older streamed output.",
      startedAt: 1_000,
      isStreaming: false,
    });
    expect(requireGroup(items[1]).role).toBe("assistant");
  });

  it("orders timestamped chat items before history messages without timestamps", () => {
    const items = buildChatItems(
      createProps({
        messages: [{ role: "assistant", content: "Missing timestamp." }],
        streamSegments: [{ text: "Timestamped stream.", ts: Number.MAX_SAFE_INTEGER }],
      }),
    );

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "stream",
      text: "Timestamped stream.",
      startedAt: Number.MAX_SAFE_INTEGER,
      isStreaming: false,
    });
    expect(messageRecord(requireGroup(items[1])).content).toBe("Missing timestamp.");
  });

  it("renders an active stream after the persisted user turn it answers", () => {
    const items = buildChatItems(
      createProps({
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "Persisted prompt." }],
            timestamp: 2_000,
          },
        ],
        stream: "Visible partial answer.",
        streamStartedAt: 1_000,
      }),
    );

    expect(items).toHaveLength(2);
    expect(requireGroup(items[0]).role).toBe("user");
    expect(items[1]).toMatchObject({
      kind: "stream",
      text: "Visible partial answer.",
      startedAt: 2_001,
      isStreaming: true,
    });
  });

  it("keeps the live stream segment even when its text matches an earlier persisted message", () => {
    // Regression: a live burst whose text is a substring of an earlier persisted
    // assistant message of the same turn used to be deduped away, stalling the
    // stream to blank until the burst's own message persisted.
    const items = buildChatItems(
      createProps({
        messages: [
          { role: "user", content: "go", timestamp: 1_000 },
          {
            role: "assistant",
            content: [{ type: "text", text: "Step one. Done." }],
            timestamp: 1_001,
          },
        ],
        stream: "Done.",
        streamStartedAt: 1_002,
      }),
    );

    expect(items.some((item) => item.kind === "stream" && item.text === "Done.")).toBe(true);
  });

  it("renders submitted queued sends as user turns before chat.send ACK", () => {
    const groups = messageGroups({
      messages: [{ role: "assistant", content: "Ready.", timestamp: 1 }],
      queue: [
        {
          id: "pending-send-1",
          text: "first visible send",
          createdAt: 2,
          sendSubmittedAtMs: 10,
          sendState: "sending",
        },
      ],
    });

    expect(groups.map((group) => group.role)).toEqual(["assistant", "user"]);
    expect(messageRecord(groups[1]!).content).toStrictEqual([
      { type: "text", text: "first visible send" },
    ]);
  });

  it("renders submitted queued attachment sends with attachment blocks before chat.send ACK", () => {
    const groups = messageGroups({
      queue: [
        {
          id: "pending-attachment-send-1",
          text: "see attached",
          createdAt: 2,
          sendSubmittedAtMs: 10,
          sendState: "sending",
          attachments: [
            {
              id: "attachment-1",
              mimeType: "image/png",
              fileName: "screenshot.png",
              previewUrl: "/media/screenshot.png",
            },
          ],
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(messageRecord(groups[0]!).content).toStrictEqual([
      { type: "text", text: "see attached" },
      {
        type: "image",
        url: "/media/screenshot.png",
        source: { type: "url", url: "/media/screenshot.png" },
      },
    ]);
  });

  it("does not collapse pending sends with matching history text", () => {
    const groups = messageGroups({
      messages: [{ role: "user", content: "same prompt", timestamp: 1 }],
      queue: [
        {
          id: "pending-send-1",
          text: "same prompt",
          createdAt: 2,
          sendSubmittedAtMs: 10,
          sendState: "sending",
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]!.messages).toHaveLength(2);
    expect(groups[0]!.messages[0]!.duplicateCount).toBeUndefined();
    expect(groups[0]!.messages[1]!.duplicateCount).toBeUndefined();
  });

  it("keeps failed queued sends out of the thread", () => {
    const groups = messageGroups({
      queue: [
        {
          id: "failed-send-1",
          text: "restore me to the composer",
          createdAt: 1,
          sendSubmittedAtMs: 10,
          sendState: "failed",
        },
      ],
    });

    expect(groups).toStrictEqual([]);
  });

  it("filters submitted queued sends while chat search is active", () => {
    const groups = messageGroups({
      searchOpen: true,
      searchQuery: "matching",
      queue: [
        {
          id: "pending-send-1",
          text: "matching prompt",
          createdAt: 1,
          sendSubmittedAtMs: 10,
          sendState: "sending",
        },
        {
          id: "pending-send-2",
          text: "unrelated prompt",
          createdAt: 2,
          sendSubmittedAtMs: 11,
          sendState: "sending",
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(messageRecord(groups[0]!).content).toStrictEqual([
      { type: "text", text: "matching prompt" },
    ]);
  });

  it("attaches lifted canvas previews to the nearest assistant turn", () => {
    const groups = messageGroups({
      messages: [
        {
          id: "assistant-with-canvas",
          role: "assistant",
          content: [{ type: "text", text: "First reply." }],
          timestamp: 1_000,
        },
        {
          id: "assistant-without-canvas",
          role: "assistant",
          content: [{ type: "text", text: "Later unrelated reply." }],
          timestamp: 2_000,
        },
      ],
      toolMessages: [
        {
          id: "tool-canvas-for-first-reply",
          role: "tool",
          toolCallId: "call-canvas-old",
          toolName: "canvas_render",
          content: JSON.stringify({
            kind: "canvas",
            view: {
              backend: "canvas",
              id: "cv_nearest_turn",
              url: "/__openclaw__/canvas/documents/cv_nearest_turn/index.html",
              title: "Nearest turn demo",
              preferred_height: 320,
            },
            presentation: {
              target: "assistant_message",
            },
          }),
          timestamp: 1_001,
        },
      ],
    });

    expect(canvasBlocksIn(groups[0]!)).toHaveLength(1);
    expect(canvasBlocksIn(groups[1]!)).toStrictEqual([]);
  });

  it("preserves a metadata-only assistant anchor when lifting canvas previews", () => {
    const groups = messageGroups({
      messages: [
        {
          id: "assistant-metadata-anchor",
          role: "assistant",
          content: SENDER_METADATA_BLOCK,
          timestamp: 1_000,
        },
      ],
      toolMessages: [
        {
          id: "tool-canvas-for-empty-anchor",
          role: "tool",
          toolCallId: "call-canvas-empty-anchor",
          toolName: "canvas_render",
          content: JSON.stringify({
            kind: "canvas",
            view: {
              backend: "canvas",
              id: "cv_empty_anchor",
              url: "/__openclaw__/canvas/documents/cv_empty_anchor/index.html",
              title: "Empty anchor demo",
              preferred_height: 320,
            },
            presentation: {
              target: "assistant_message",
            },
          }),
          timestamp: 1_001,
        },
      ],
    });

    expect(
      groups.some((group) => firstMessageContent(group).some((block) => isCanvasBlock(block))),
    ).toBe(true);
  });

  it("does not lift generic view handles from non-canvas payloads", () => {
    const groups = messageGroups({
      messages: [
        {
          id: "assistant-generic-inline",
          role: "assistant",
          content: [{ type: "text", text: "Rendered the item inline." }],
          timestamp: 1000,
        },
      ],
      toolMessages: [
        {
          id: "tool-generic-inline",
          role: "tool",
          toolCallId: "call-generic-inline",
          toolName: "plugin_card_details",
          content: JSON.stringify({
            selected_item: {
              summary: {
                label: "Alpha",
                meaning: "Generic example",
              },
              view: {
                backend: "canvas",
                id: "cv_generic_inline",
                url: "/__openclaw__/canvas/documents/cv_generic_inline/index.html",
                title: "Inline generic preview",
                preferred_height: 420,
              },
            },
          }),
          timestamp: 1001,
        },
      ],
    });

    expect(canvasBlocksIn(groups[0]!)).toStrictEqual([]);
  });

  it("lifts streamed canvas toolresult blocks into the assistant bubble", () => {
    const groups = messageGroups({
      messages: [
        {
          id: "assistant-streamed-artifact",
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
          timestamp: 1000,
        },
      ],
      toolMessages: [
        {
          id: "tool-streamed-artifact",
          role: "assistant",
          toolCallId: "call_streamed_artifact",
          timestamp: 999,
          content: [
            {
              type: "toolcall",
              name: "canvas_render",
              arguments: { source: { type: "handle", id: "cv_streamed_artifact" } },
            },
            {
              type: "toolresult",
              name: "canvas_render",
              text: JSON.stringify({
                kind: "canvas",
                view: {
                  backend: "canvas",
                  id: "cv_streamed_artifact",
                  url: "/__openclaw__/canvas/documents/cv_streamed_artifact/index.html",
                  title: "Streamed demo",
                  preferred_height: 320,
                },
                presentation: {
                  target: "assistant_message",
                },
              }),
            },
          ],
        },
      ],
    });

    const assistantGroup = groups.find((group) => group.role === "assistant");
    expect(assistantGroup).toBeDefined();

    const canvasBlocks = canvasBlocksIn(assistantGroup as MessageGroup);
    expect(canvasBlocks).toHaveLength(1);
    const canvasBlock = requireRecord(canvasBlocks[0]);
    const preview = requireRecord(canvasBlock.preview);
    expect(preview.viewId).toBe("cv_streamed_artifact");
    expect(preview.title).toBe("Streamed demo");
  });

  it("explains compaction boundaries and exposes the checkpoint action", () => {
    const items = buildChatItems(
      createProps({
        messages: [
          {
            role: "system",
            timestamp: 2_000,
            __openclaw: {
              kind: "compaction",
              id: "checkpoint-1",
            },
          },
        ],
      }),
    );

    expect(items).toHaveLength(1);
    const divider = requireRecord(items[0]);
    expect(divider.kind).toBe("divider");
    expect(divider.label).toBe("Compacted history");
    expect(divider.description).toBe(
      "The compacted transcript is preserved as a checkpoint. Open session checkpoints to branch or restore from that compacted view.",
    );
    const action = requireRecord(divider.action);
    expect(action.kind).toBe("session-checkpoints");
    expect(action.label).toBe("Open checkpoints");
  });

  it("keeps a live tool message's key stable as history grows", () => {
    // Live tool cards live in toolMessages and are keyed before the message is
    // persisted. The key must not move when history length changes mid-run, or
    // `repeat` remounts the card and replays its entrance animation in a loop.
    const liveTool = {
      role: "tool",
      toolCallId: "call-edit-1",
      toolName: "edit",
      content: "edit output",
      timestamp: 1_000,
    };
    const keyOf = (historyLen: number) => {
      const groups = messageGroups({
        messages: Array.from({ length: historyLen }, (_, i) => ({
          role: "assistant",
          content: [{ type: "text", text: `reply ${i}` }],
          timestamp: 500 + i,
        })),
        toolMessages: [liveTool],
      });
      const toolGroup = groups.find((group) => group.role === "tool");
      return toolGroup?.messages[0]?.key;
    };

    const keyWithShortHistory = keyOf(1);
    const keyWithLongHistory = keyOf(4);
    expect(keyWithShortHistory).toBe("tool:tool:call-edit-1");
    expect(keyWithLongHistory).toBe(keyWithShortHistory);
  });

  it("keeps a persisted message's key stable when older history pages prepend", () => {
    // chat.history projects each stored message with __openclaw.id (the
    // SessionEntry id) and no top-level id. Older pages are prepended one at a
    // time by the automatic drain, so a position-derived key would move every
    // message and remount the whole transcript page after page.
    const persisted = (id: string, text: string) => ({
      role: "assistant",
      content: [{ type: "text", text }],
      __openclaw: { id },
    });
    const keysOf = (older: unknown[]) =>
      messageGroups({
        messages: [
          ...older,
          persisted("entry-late-1", "reply"),
          persisted("entry-late-2", "reply 2"),
        ],
      }).flatMap((group) => group.messages.map((entry) => entry.key));

    const before = keysOf([]);
    const after = keysOf([persisted("entry-old-1", "older"), persisted("entry-old-2", "older 2")]);
    expect(before).toEqual(["msg:entry:entry-late-1", "msg:entry:entry-late-2"]);
    expect(after.slice(2)).toEqual(before);
  });

  function branchPoint(overrides: Partial<SessionBranchPoint>): SessionBranchPoint {
    return {
      entryId: "e1",
      parentId: null,
      childCount: 2,
      childIds: ["orig", "marker"],
      activeChildId: "marker",
      isActive: true,
      isLeaf: false,
      timestamp: "2026-01-01T00:00:00.000Z",
      type: "message",
      ...overrides,
    };
  }

  function withEntryId(message: Record<string, unknown>, id: string): Record<string, unknown> {
    return { ...message, __openclaw: { id } };
  }

  it("anchors an edit branch before the active child's first visible message", () => {
    // Non-root edit: branch point at parent P, active child is the (non-visible)
    // branch marker, and the first visible message after it is the edited turn.
    const items = buildChatItems(
      createProps({
        messages: [
          withEntryId({ role: "user", content: "parent", timestamp: 1000 }, "P"),
          withEntryId({ role: "user", content: "edited", timestamp: 1001 }, "C"),
        ],
        branchPoints: [
          branchPoint({ entryId: "P", childIds: ["orig", "marker"], activeChildId: "marker" }),
        ],
        branchActivePath: ["P", "marker", "C"],
      }),
    );

    const branchIndex = items.findIndex((item) => item.kind === "branch-point");
    expect(branchIndex).toBe(1); // between the parent group and the edited message
    expect(items[branchIndex]).toMatchObject({
      kind: "branch-point",
      entryId: "P",
      childCount: 2,
      activeChildIndex: 1, // "marker" is the second child → counter shows 2 / 2
    });
    expect(items.at(-1)?.kind).not.toBe("branch-point");
  });

  it("emits a divider for a branch point whose parent is a non-rendering marker", () => {
    // Regression: re-editing an already-edited message parents the new turn onto
    // the first edit's branch marker, so the branch point keys onto the marker —
    // an entry that renders no message. The divider must still anchor above the
    // next visible active-path message instead of being silently dropped.
    const items = buildChatItems(
      createProps({
        messages: [
          withEntryId({ role: "user", content: "parent", timestamp: 1000 }, "P"),
          withEntryId({ role: "user", content: "re-edited", timestamp: 1002 }, "C"),
        ],
        branchPoints: [
          branchPoint({ entryId: "marker", childIds: ["origEdit", "C"], activeChildId: "C" }),
        ],
        branchActivePath: ["P", "marker", "C"],
      }),
    );

    const branchIndex = items.findIndex((item) => item.kind === "branch-point");
    expect(branchIndex).toBeGreaterThanOrEqual(0);
    expect(items[branchIndex]).toMatchObject({
      kind: "branch-point",
      entryId: "marker",
      childCount: 2,
    });
    // Anchored inline above the re-edited message, never left dangling at the end.
    expect(items.at(-1)?.kind).not.toBe("branch-point");
  });

  it("anchors a first-message edit above the first visible message, not detached", () => {
    // Root edit: parent is the root, so the divider lands above the first
    // visible (edited) message in-context rather than orphaned at the top.
    const items = buildChatItems(
      createProps({
        messages: [withEntryId({ role: "user", content: "edited first", timestamp: 2000 }, "C")],
        branchPoints: [
          branchPoint({
            entryId: "__root__",
            childIds: ["abandoned", "marker"],
            activeChildId: "marker",
          }),
        ],
        branchActivePath: ["marker", "C"],
      }),
    );

    expect(items[0]).toMatchObject({ kind: "branch-point", entryId: "__root__", childCount: 2 });
    expect(items[1]?.kind).toBe("group"); // the edited message renders right below
  });

  it("drops an early fork whose parent is scrolled out, never anchoring it to a later message", () => {
    // The fork's parent (P0) and active child sit above the loaded window, so
    // the divider must not attach to the only loaded message (C).
    const items = buildChatItems(
      createProps({
        messages: [withEntryId({ role: "user", content: "recent", timestamp: 5000 }, "C")],
        branchPoints: [
          branchPoint({ entryId: "P0", childIds: ["orig", "marker"], activeChildId: "marker" }),
        ],
        branchActivePath: ["P0", "marker", "P1", "P2", "C"],
      }),
    );

    expect(items.some((item) => item.kind === "branch-point")).toBe(false);
  });

  it("drops a branch point whose active child is off the loaded path", () => {
    const items = buildChatItems(
      createProps({
        messages: [withEntryId({ role: "user", content: "only", timestamp: 1000 }, "P")],
        // activeChildId resolves to nothing in activePath, so there is no anchor.
        branchPoints: [branchPoint({ entryId: "P", activeChildId: "ghost" })],
        branchActivePath: ["P"],
      }),
    );

    expect(items.some((item) => item.kind === "branch-point")).toBe(false);
  });
});

function canvasBlocksIn(group: MessageGroup): unknown[] {
  return firstMessageContent(group).filter((block) => isCanvasBlock(block));
}

function isCanvasBlock(block: unknown): boolean {
  return (
    Boolean(block) &&
    typeof block === "object" &&
    (block as { type?: unknown; preview?: { kind?: unknown } }).type === "canvas" &&
    (block as { preview?: { kind?: unknown } }).preview?.kind === "canvas"
  );
}

function createAssistantCanvasBlock(params: { suffix: string }) {
  const viewId = `cv_inline_${params.suffix}`;
  return {
    type: "canvas",
    preview: {
      kind: "canvas",
      surface: "assistant_message",
      render: "url",
      viewId,
      title: "Inline demo",
      url: `/__openclaw__/canvas/documents/${viewId}/index.html`,
      preferredHeight: 360,
    },
  };
}
