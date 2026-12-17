import type { AssistantMessage, ProviderReplayState } from "@openclaw/llm-core";
import {
  isCompactionReplayCheckpoint,
  stripCompactionReplayCheckpoint,
} from "./provider-compaction-checkpoint.js";

export {
  isCompactionReplayCheckpoint,
  stripCompactionReplayCheckpoint,
  stripCompactionReplayCheckpointInPlace,
} from "./provider-compaction-checkpoint.js";

/** Preserve the covered prefix and reindex checkpoints after known content removals. */
export function replaceCompactionReplayOwnerContent<
  T extends { content: AssistantMessage["content"]; providerReplay?: unknown },
>(message: T, content: AssistantMessage["content"]): T {
  const next = { ...message, content };
  const replay = message.providerReplay;
  if (!isCompactionReplayCheckpoint(replay)) {
    return next;
  }
  const replayRecord = replay as { type?: string; replayIndex?: number };
  if (replayRecord.type === "openai-responses-retained-compaction") {
    // This checkpoint is anchored to retained user turns, not assistant content indexes.
    return next;
  }
  const replayIndex = replayRecord.replayIndex ?? 0;
  if (
    (content.length === 0 && message.content.length > 0) ||
    replayIndex > message.content.length
  ) {
    return stripCompactionReplayCheckpoint(next);
  }
  // Same-position rewrites after the checkpoint (such as tool-call id repair)
  // change only the replayed suffix, not the prefix covered by its opaque state.
  if (
    content.length === message.content.length &&
    content.slice(0, replayIndex).every((block, index) => block === message.content[index])
  ) {
    return next;
  }
  let sourceIndex = 0;
  let nextReplayIndex = 0;
  const unambiguous = content.every((block) => {
    const index = message.content.indexOf(block, sourceIndex);
    sourceIndex = index + 1;
    nextReplayIndex += index >= 0 && index < replayIndex ? 1 : 0;
    return index >= 0;
  });
  if (!unambiguous) {
    return stripCompactionReplayCheckpoint(next);
  }
  return nextReplayIndex === replayIndex
    ? next
    : { ...next, providerReplay: { ...replay, replayIndex: nextReplayIndex } as ProviderReplayState };
}
