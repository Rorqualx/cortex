#!/usr/bin/env node
// Query-conditioned history-selection eval (QW-3, 2026-12-19 — zero-train,
// ROCC-style probe; the decision input for ARCH-2's risk-controlled,
// query-conditioned compression closed loop).
//
// Question: at a fixed token budget (~64), does ranking prior conversation
// turns against the LIVE query — using the L3 retrieval primitives
// (classifyQueryIntent → routed scoring preset, retrieveTopK with the
// information-density reranker) — recall more answer-bearing facts than
// plain recency truncation? ROCC's published numbers say query-matched
// history beats recency windowing; this measures it on OUR retrieval stack.
//
// Method: seeded synthetic conversations. Each turn carries one planted fact
// written into a throwaway Storage (real L2 chunk path, real scoring). The
// target fact is deliberately planted EARLY — outside any recency tail — and
// every conversation spends the SAME budget two ways:
//   1. query-conditioned: retrieveTopK(mode "routed", rerankByDensity) →
//      greedy pack under budget;
//   2. recency: all facts ordered by createdAt desc → greedy pack under budget.
// Recall = fraction of conversations whose target fact lands inside the pack.
// Zero LLM calls, zero network, read-only apart from a temp storage dir and
// the optional --out manifest. Deterministic for a given --seed.
//
// Production wiring is deliberately NOT touched: compaction selection stays
// category/pressure-heuristic (applyCategoryBudget*); this harness only
// produces the numbers that decide whether wiring is worth an ARCH-2 design
// doc. The history-selection experiment lives here (memory-l3 side) —
// src/compression only compresses tool-result content, not history.
//
// Usage:
//   node --import tsx extensions/memory-l3/scripts/query-conditioned-window-eval.ts \
//     [--conversations=N] [--turns=N] [--budget=N] [--seed=N] \
//     [--out=<manifest.json>] [--verbose]
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { classifyQueryIntent, DEFAULT_RETRIEVAL_CONFIG, retrieveTopK } from "../src/retrieval.js";
import { Storage } from "../src/storage.js";
import { estimateMessageTokens } from "../src/token-estimate.js";

const DEFAULT_CONVERSATIONS = 40;
const DEFAULT_TURNS = 12;
const DEFAULT_BUDGET_TOKENS = 64;
const DEFAULT_SEED = 20261219;
// All chunk timestamps live strictly before this instant so the causal-prefix
// guard (QW-A) never drops facts from the ranking.
const EVAL_NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const TURN_SPAN_MS = 60 * 60 * 1000;

/** Deterministic seeded PRNG (mulberry32) — same seed, same conversations. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Planted-fact topic pool. Subjects deliberately share loose vocabulary
 * ("password", "key", "rotation", "deploy") across rows so lexical ranking
 * must resolve multi-token subject matches rather than single keyword hits.
 */
export const TOPIC_POOL: ReadonlyArray<{ subject: string; attribute: string; query: string }> = [
  {
    subject: "router admin password",
    attribute: "stored in the vault-7 folder",
    query: "Where is the router admin password stored?",
  },
  {
    subject: "laptop firmware password",
    attribute: "reset only by the depot in Boulder",
    query: "Who can reset the laptop firmware password?",
  },
  {
    subject: "greenhouse thermal mass",
    attribute: "crushed basalt from the Morrison quarry",
    query: "What material forms the greenhouse thermal mass?",
  },
  {
    subject: "greenhouse backup heater",
    attribute: "a propane unit rated twelve kilowatts",
    query: "What is the greenhouse backup heater?",
  },
  {
    subject: "Japan ferry booking",
    attribute: "held on the Setonaikai overnight line",
    query: "Which line holds the Japan ferry booking?",
  },
  {
    subject: "Japan rail pass",
    attribute: "activated after the Osaka leg",
    query: "When is the Japan rail pass activated?",
  },
  {
    subject: "api signing key",
    attribute: "rotated on the third of each month",
    query: "When does the api signing key rotate?",
  },
  {
    subject: "database encryption key",
    attribute: "split across two hardware tokens",
    query: "How is the database encryption key held?",
  },
  {
    subject: "deploy pipeline owner",
    attribute: "the platform on-call rotation",
    query: "Who owns the deploy pipeline?",
  },
  {
    subject: "nightly deploy window",
    attribute: "locked to the 02:00 slot",
    query: "When is the nightly deploy window?",
  },
  {
    subject: "manga archive mirror",
    attribute: "synced to the Huey NAS share",
    query: "Where does the manga archive mirror sync?",
  },
  {
    subject: "scan pipeline cache",
    attribute: "invalidated before every loop",
    query: "When is the scan pipeline cache invalidated?",
  },
  {
    subject: "Pi-hole upstream",
    attribute: "unbound at 192.168.50.128",
    query: "What is the Pi-hole upstream resolver?",
  },
  {
    subject: "Docker host nickname",
    attribute: "HueyTheDestroyer at dot one eighty-five",
    query: "What is the Docker host called?",
  },
  {
    subject: "FreeBSD sensor bus",
    attribute: "I2C address 0x40 on bus one",
    query: "Where does the FreeBSD sensor sit?",
  },
  {
    subject: "kettle descaling schedule",
    attribute: "every third Sunday with citric acid",
    query: "When is the kettle descaled?",
  },
];

export type ConversationFact = {
  turnIndex: number;
  factId: string;
  text: string;
  createdAt: number;
  isTarget: boolean;
};

export type Conversation = {
  seed: number;
  facts: ConversationFact[];
  targetFactId: string;
  query: string;
  intent: ReturnType<typeof classifyQueryIntent>;
};

/**
 * One synthetic conversation: `turns` distinct topics from the pool (seeded,
 * no repeats), one planted fact per turn. The target fact sits at
 * floor(turns/3) — deliberately early, so no recency tail can reach it at the
 * default budget. Turn order == recency order (createdAt ascends with index).
 */
export function buildConversation(seed: number, turns: number): Conversation {
  const rng = mulberry32(seed);
  const start = Math.floor(rng() * TOPIC_POOL.length);
  const topics = Array.from(
    { length: turns },
    (_, i) => TOPIC_POOL[(start + i * 7) % TOPIC_POOL.length],
  );
  const targetIndex = Math.floor(turns / 3);
  const query = topics[targetIndex].query;
  const facts: ConversationFact[] = topics.map((topic, i) => ({
    turnIndex: i,
    factId: `c${seed}-f${i}`,
    text: `The ${topic.subject} is ${topic.attribute}.`,
    createdAt: EVAL_NOW - (turns - i) * TURN_SPAN_MS,
    isTarget: i === targetIndex,
  }));
  return {
    seed,
    facts,
    targetFactId: facts[targetIndex].factId,
    query,
    intent: classifyQueryIntent(query),
  };
}

/** Token cost of one fact under the runtime's own estimator (chars/4 + 1). */
export function estimateFactTokens(text: string): number {
  return estimateMessageTokens({ role: "user", content: text });
}

export type PackedFact = { factId: string; text: string; tokens: number };

/**
 * Greedy budget packing, in the given order: keep taking facts until the
 * next one would overflow `budgetTokens`. This is the shared budget rule for
 * both strategies — only the ORDER differs (query-ranked vs recency).
 */
export function packUnderBudget(
  ordered: ReadonlyArray<{ factId: string; text: string }>,
  budgetTokens: number,
): PackedFact[] {
  const packed: PackedFact[] = [];
  let used = 0;
  for (const fact of ordered) {
    const tokens = estimateFactTokens(fact.text);
    if (used + tokens > budgetTokens) {
      continue; // try smaller facts further down the order before giving up
    }
    packed.push({ factId: fact.factId, text: fact.text, tokens });
    used += tokens;
  }
  return packed;
}

export type ConversationOutcome = {
  seed: number;
  intent: string;
  queryConditionedHit: boolean;
  recencyHit: boolean;
  queryConditionedPacked: number;
  recencyPacked: number;
  queryConditionedTokens: number;
  recencyTokens: number;
  targetFactId: string;
};

export type EvalSummary = {
  conversations: number;
  turns: number;
  budgetTokens: number;
  seed: number;
  queryConditionedRecall: number;
  recencyRecall: number;
  meanQueryConditionedTokens: number;
  meanRecencyTokens: number;
  perConversation: ConversationOutcome[];
};

/**
 * Runs one conversation through both strategies against a REAL Storage:
 * turns are written as L2 chunks, then (1) retrieveTopK in routed mode with
 * the density reranker ranks facts against the live query, (2) recency
 * orders facts by createdAt desc. Both feed the same greedy budget pack.
 */
export async function runConversation(
  conversation: Conversation,
  budgetTokens: number,
  storageDir: string,
): Promise<ConversationOutcome> {
  const storage = new Storage(storageDir);
  for (const fact of conversation.facts) {
    await storage.writeL2Chunk(
      {
        id: `conv-${conversation.seed}-turn-${fact.turnIndex}`,
        agentId: "eval-rocc",
        startTurnIndex: fact.turnIndex,
        endTurnIndex: fact.turnIndex + 1,
        createdAt: fact.createdAt,
        facts: [
          {
            id: fact.factId,
            text: fact.text,
            importance: 0.5,
            createdAt: fact.createdAt,
            dedupKey: `dedup:${fact.factId}`,
          },
        ],
        typedFacts: [],
        dedupKeys: [`dedup:${fact.factId}`],
      },
      "",
    );
  }
  const { facts: ranked } = await retrieveTopK({
    query: conversation.query,
    storage,
    topK: conversation.facts.length,
    now: EVAL_NOW,
    retrievalConfig: { ...DEFAULT_RETRIEVAL_CONFIG, mode: "routed" },
    rerankByDensity: true,
  });
  const queryOrdered = ranked.map((item) => ({ factId: item.fact.id, text: item.fact.text }));
  const recencyOrdered = [...conversation.facts]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((fact) => ({ factId: fact.factId, text: fact.text }));
  const queryPack = packUnderBudget(queryOrdered, budgetTokens);
  const recencyPack = packUnderBudget(recencyOrdered, budgetTokens);
  return {
    seed: conversation.seed,
    intent: conversation.intent,
    queryConditionedHit: queryPack.some((f) => f.factId === conversation.targetFactId),
    recencyHit: recencyPack.some((f) => f.factId === conversation.targetFactId),
    queryConditionedPacked: queryPack.length,
    recencyPacked: recencyPack.length,
    queryConditionedTokens: queryPack.reduce((sum, f) => sum + f.tokens, 0),
    recencyTokens: recencyPack.reduce((sum, f) => sum + f.tokens, 0),
    targetFactId: conversation.targetFactId,
  };
}

/** Full eval sweep: N seeded conversations, one throwaway Storage each. */
export async function runEval(options?: {
  conversations?: number;
  turns?: number;
  budgetTokens?: number;
  seed?: number;
}): Promise<EvalSummary> {
  const conversations = options?.conversations ?? DEFAULT_CONVERSATIONS;
  const turns = options?.turns ?? DEFAULT_TURNS;
  const budgetTokens = options?.budgetTokens ?? DEFAULT_BUDGET_TOKENS;
  const seed = options?.seed ?? DEFAULT_SEED;
  const outcomes: ConversationOutcome[] = [];
  for (let i = 0; i < conversations; i++) {
    const conversation = buildConversation(seed + i * 101, turns);
    const storageDir = mkdtempSync(path.join(os.tmpdir(), "rocc-window-eval-"));
    try {
      outcomes.push(await runConversation(conversation, budgetTokens, storageDir));
    } finally {
      rmSync(storageDir, { recursive: true, force: true });
    }
  }
  const hits = (key: "queryConditionedHit" | "recencyHit") => outcomes.filter((o) => o[key]).length;
  return {
    conversations,
    turns,
    budgetTokens,
    seed,
    queryConditionedRecall: conversations > 0 ? hits("queryConditionedHit") / conversations : 0,
    recencyRecall: conversations > 0 ? hits("recencyHit") / conversations : 0,
    meanQueryConditionedTokens:
      conversations > 0
        ? outcomes.reduce((sum, o) => sum + o.queryConditionedTokens, 0) / conversations
        : 0,
    meanRecencyTokens:
      conversations > 0 ? outcomes.reduce((sum, o) => sum + o.recencyTokens, 0) / conversations : 0,
    perConversation: outcomes,
  };
}

function parseArgs(argv: string[]): {
  conversations?: number;
  turns?: number;
  budgetTokens?: number;
  seed?: number;
  out?: string;
  verbose?: boolean;
} {
  const opts: ReturnType<typeof parseArgs> = {};
  for (const arg of argv) {
    if (arg.startsWith("--conversations=")) opts.conversations = Number(arg.split("=")[1]);
    else if (arg.startsWith("--turns=")) opts.turns = Number(arg.split("=")[1]);
    else if (arg.startsWith("--budget=")) opts.budgetTokens = Number(arg.split("=")[1]);
    else if (arg.startsWith("--seed=")) opts.seed = Number(arg.split("=")[1]);
    else if (arg.startsWith("--out=")) opts.out = arg.slice("--out=".length);
    else if (arg === "--verbose") opts.verbose = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const summary = await runEval(opts);
  console.log("Query-conditioned history-selection eval (QW-3, zero-train ROCC probe)");
  console.log(
    `  conversations=${summary.conversations} turns=${summary.turns} budget=${summary.budgetTokens}t seed=${summary.seed}`,
  );
  console.log(
    `  query-conditioned recall: ${(summary.queryConditionedRecall * 100).toFixed(1)}% (mean ${summary.meanQueryConditionedTokens.toFixed(0)}t packed)`,
  );
  console.log(
    `  recency recall:           ${(summary.recencyRecall * 100).toFixed(1)}% (mean ${summary.meanRecencyTokens.toFixed(0)}t packed)`,
  );
  console.log(
    `  delta (query - recency):  ${((summary.queryConditionedRecall - summary.recencyRecall) * 100).toFixed(1)} points`,
  );
  if (opts.verbose) {
    for (const o of summary.perConversation) {
      console.log(
        `  [seed ${o.seed}] intent=${o.intent} qc=${o.queryConditionedHit ? "HIT" : "miss"} (${o.queryConditionedPacked}f/${o.queryConditionedTokens}t) recency=${o.recencyHit ? "HIT" : "miss"} (${o.recencyPacked}f/${o.recencyTokens}t)`,
      );
    }
  }
  if (opts.out) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(opts.out, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`  manifest: ${opts.out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
