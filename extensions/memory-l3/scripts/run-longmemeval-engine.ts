#!/usr/bin/env node --import tsx
// Real-engine LongMemEval runner (ZenBrain proof harness, P0a + P0b).
//
// Unlike run-longmemeval.mjs — a standalone adapter that REIMPLEMENTS retrieval
// with its own hardcoded weights (W_LEX=0.6, RRF) and therefore proves nothing
// about shipped code — this runner drives the PRODUCTION path end to end:
//   haystack sessions -> compactSession (real extraction/grounding/dedup)
//   -> consolidateLongTerm[+Typed] (real promotion/forgetting/reconciliation)
//   -> retrieveTopK (real 7-anchor fusion + Hebbian + FSRS)
//   -> formatMemorySection (the real injected "## Memory" block)
//   -> GLM answers; output is hypothesis.jsonl for score-longmemeval.mjs.
//
// Each question runs in an isolated temp workspace so haystacks never leak
// across questions (LongMemEval semantics: each question has its own history).
//
// P0b ablation surface (env-only; NO openclaw.json keys per the config-bloat
// rule). One flag per mechanism so a delta is attributable to ONE change:
//   ZENBRAIN_ABLATE_SEMANTIC=1   weightSemantic=0 + no query embedding (lexical+BM25 only)
//   ZENBRAIN_ABLATE_BM25=1       weightBm25=0
//   ZENBRAIN_ABLATE_HEBBIAN=1    hebbian.enabled=false
//   ZENBRAIN_HEBBIAN_2HOP=<f>    hebbian.twoHopDecay=f (G4 2-hop experiment; default 0)
//   ZENBRAIN_ABLATE_TYPED=1      weightTypedFactTierBoost=0
//   ZENBRAIN_ABLATE_FSRS=1       useFsrs=false (uniform exponential decay)
//   ZENBRAIN_ABLATE_EPOCH_FIRST=1 retrieval.useEpochFirst=false (full scan)
//   ZENBRAIN_TOPK=<n>            retrieval depth (default 20; prod assemble uses 5)
//   ZENBRAIN_SCORING_JSON='{...}' deep-merge override onto ScoringConfig (sweeps)
//   ZENBRAIN_DEDUP_COSINE=1      G2 embedding-cosine dedup + interference
//   ZENBRAIN_RECALL_STABILITY=1  G3 retrieval reaffirms archival durability
//   ZENBRAIN_REFLECTION=1        G1 generative reflection (insight tier)
//   ZENBRAIN_HEBBIAN_EXPAND=<n>  G4 pattern completion (pull neighbors of top-n hits)
//   ZENBRAIN_EVIDENCE_DRILL=1    QW-C evidence-conditioned drill round (missing-anchor re-query)
//
// Usage:
//   node --import tsx extensions/memory-l3/scripts/run-longmemeval-engine.ts \
//     [--limit=N] [--type=TYPE] [--stratified=PER_TYPE] [--concurrency=N] \
//     [--oracle=PATH] [--skillforge=DIR] [--cache=DIR]
//
// --cache=DIR ingests each question's haystack ONCE (L2 only) into <DIR>/<qid>,
// then every ablation arm/seed copies that store and runs only the cheap
// consolidate+retrieve+answer phase — the key to an affordable ablation matrix
// (ingestion is ~30 LLM calls/question; the per-arm phase is ~3). Delete <DIR>
// to rebuild. Ingestion is arm-independent: consolidation (G1/G2/G3) runs in the
// per-arm phase, so one cache serves all arms.
//
// Requires: oracle JSON (default /tmp/longmemeval/oracle.json), an Ollama
// embedder (unless ZENBRAIN_ABLATE_SEMANTIC), and a zai key (env or auth-profiles).

import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { compactSession } from "../src/compaction.js";
import type { EmbeddingProvider } from "../src/engine.js";
import { DEFAULT_HEBBIAN_CONFIG, type HebbianConfig } from "../src/hebbian.js";
import { IngestBuffer } from "../src/ingest.js";
import { createAnthropicCaller, createGlmCaller, type UsageCallback } from "../src/llm.js";
import { consolidateLongTermTyped } from "../src/longterm-typed.js";
import {
  consolidateLongTerm,
  DEFAULT_LONG_TERM_CONFIG,
  type LongTermConfig,
} from "../src/longterm.js";
import { reconcileCrossBrain, reconcileProseInterference } from "../src/reconciliation.js";
import { DEFAULT_REFLECTION_CONFIG, reflectAndStore } from "../src/reflection.js";
import {
  DEFAULT_RETRIEVAL_CONFIG,
  formatMemorySection,
  retrieveTopK,
  type RetrievalConfig,
} from "../src/retrieval.js";
import { DEFAULT_SCORING_CONFIG, type ScoringConfig } from "../src/scoring.js";
import { Storage } from "../src/storage.js";
import type { L3State } from "../src/types.js";
// REMORY compaction proxy metrics (QW2, 2026-10-09): repeated tool outputs +
// tool errors over the replayed session log, emitted alongside recall scores.
import {
  computeCompactionProxyMetrics,
  sumCompactionProxyMetrics,
} from "./compaction-proxy-metrics.mjs";
// Slate-completeness classifier (QW1, 2026-11-14): shared with the scorer so
// the verdict vocabulary stays single-sourced across runner and aggregator.
import { classifySlateCompleteness } from "./score-longmemeval.mjs";

const HOME = os.homedir();
const BATCH_TOKENS = 4000; // mirrors AFTER_TURN_COMPACTION_THRESHOLD_TOKENS
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const EMBED_MODEL = process.env.EMBED_MODEL ?? "nomic-embed-text";
const QUESTION_TYPES = [
  "single-session-user",
  "single-session-assistant",
  "single-session-preference",
  "multi-session",
  "knowledge-update",
  "temporal-reasoning",
];

const args = process.argv.slice(2);
const argVal = (name: string): string | null => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split("=").slice(1).join("=") : null;
};
const LIMIT = Number.parseInt(argVal("limit") ?? "5", 10);
const TYPE = argVal("type") ?? "single-session-user";
const STRATIFIED = argVal("stratified") ? Number.parseInt(argVal("stratified")!, 10) : null;
const CONCURRENCY = Number.parseInt(argVal("concurrency") ?? "1", 10);
const ORACLE_PATH = argVal("oracle") ?? "/tmp/longmemeval/oracle.json";
// G5: point retrieval at a skill-forge dir so the procedural tier participates.
const SKILLFORGE = argVal("skillforge") ?? undefined;
// Ingested-store cache dir. When set, each question's haystack is ingested once
// (L2 only — arm-independent) into <cache>/<qid>; every ablation arm then copies
// that store and runs the cheap consolidate+retrieve+answer phase, turning the
// ~30-LLM-call/question ingestion into a one-time cost across arms and seeds.
const CACHE_DIR = argVal("cache") ?? undefined;
// Budget (topK) resolution: --topk=<n>|full CLI arg > ZENBRAIN_TOPK env > default 20.
// "full" means no budget truncation — a sentinel above any realistic fact count,
// so retrieveTopK returns everything the store can offer. Used by sweep-topk.mjs
// to produce the accuracy-vs-budget curve (analysis 2026-10-15, finding 9).
const TOP_K_ARG = argVal("topk");
const FULL_TOP_K = 1_000_000;
const TOP_K =
  TOP_K_ARG === "full"
    ? FULL_TOP_K
    : Number.parseInt(TOP_K_ARG ?? process.env.ZENBRAIN_TOPK ?? "20", 10);
if (!Number.isFinite(TOP_K) || TOP_K < 1) {
  throw new Error(
    `Invalid topK budget: ${TOP_K_ARG ?? process.env.ZENBRAIN_TOPK} (use --topk=<n> or --topk=full)`,
  );
}

const ANSWER_SYSTEM_PROMPT = `You answer a question about a user using only the provided memory facts.
Output exactly two lines:
Step 1: <one sentence naming the relevant facts>
Answer: <bare answer — number, name, date, or comma-separated list>
Commit to a best-effort answer; never reply UNKNOWN. Use dates/durations exactly as the facts state them.`;

type LmeTurn = { role: string; content: string };
type LmeQuestion = {
  question_id: string;
  question_type: string;
  question: string;
  answer: string | number;
  question_date: string;
  haystack_dates?: string[];
  haystack_sessions: LmeTurn[][];
  /** QW1 (2026-11-14): LongMemEval gold-evidence haystack session indices
   * (present on injection-type questions). Exact slate-completeness gold IDs. */
  question_answer_injection_ids?: number[];
};

// ---- P0b: resolve the ablation config from env -----------------------------

type Ablation = {
  scoring: ScoringConfig;
  hebbian: HebbianConfig;
  retrieval: RetrievalConfig;
  longTerm: LongTermConfig;
  interferenceCosineThreshold: number | null;
  reflection: boolean;
  useQueryEmbedding: boolean;
  label: string;
};

function resolveAblation(): Ablation {
  const scoring: ScoringConfig = { ...DEFAULT_SCORING_CONFIG };
  const hebbian: HebbianConfig = { ...DEFAULT_HEBBIAN_CONFIG };
  const retrieval: RetrievalConfig = { ...DEFAULT_RETRIEVAL_CONFIG };
  const longTerm: LongTermConfig = { ...DEFAULT_LONG_TERM_CONFIG };
  let interferenceCosineThreshold: number | null = null;
  let reflection = false;
  const on = (k: string) => process.env[k] === "1";
  const flags: string[] = [];

  let useQueryEmbedding = true;
  if (on("ZENBRAIN_ABLATE_SEMANTIC")) {
    scoring.weightSemantic = 0;
    useQueryEmbedding = false;
    flags.push("no-semantic");
  }
  if (on("ZENBRAIN_ABLATE_BM25")) {
    scoring.weightBm25 = 0;
    flags.push("no-bm25");
  }
  if (on("ZENBRAIN_ABLATE_HEBBIAN")) {
    hebbian.enabled = false;
    flags.push("no-hebbian");
  }
  if (process.env.ZENBRAIN_HEBBIAN_2HOP) {
    hebbian.twoHopDecay = Number(process.env.ZENBRAIN_HEBBIAN_2HOP);
    flags.push(`2hop=${hebbian.twoHopDecay}`);
  }
  // G4 pattern completion: pull neighbors of the top-N hits into results.
  if (process.env.ZENBRAIN_HEBBIAN_EXPAND) {
    hebbian.expandTopN = Number(process.env.ZENBRAIN_HEBBIAN_EXPAND);
    flags.push(`expand=${hebbian.expandTopN}`);
  }
  if (on("ZENBRAIN_ABLATE_TYPED")) {
    scoring.weightTypedFactTierBoost = 0;
    flags.push("no-typed");
  }
  if (on("ZENBRAIN_ABLATE_FSRS")) {
    scoring.useFsrs = false;
    flags.push("no-fsrs");
  }
  if (on("ZENBRAIN_ABLATE_EPOCH_FIRST")) {
    retrieval.useEpochFirst = false;
    flags.push("no-epoch-first");
  }
  if (process.env.ZENBRAIN_SCORING_JSON) {
    Object.assign(scoring, JSON.parse(process.env.ZENBRAIN_SCORING_JSON));
    flags.push("scoring-json");
  }
  // G2: embedding-cosine dedup (long-term redundancy) + interference. Recalibrates
  // the long-term cosine threshold off its inherited jaccard value and turns on
  // the cosine path in prose interference (off by default = today's behavior).
  if (on("ZENBRAIN_DEDUP_COSINE")) {
    longTerm.semanticDedupCosineThreshold = Number(
      process.env.ZENBRAIN_DEDUP_COSINE_THRESHOLD ?? "0.92",
    );
    interferenceCosineThreshold = Number(process.env.ZENBRAIN_INTERFERENCE_COSINE ?? "0.7");
    flags.push(
      `dedup-cosine(d=${longTerm.semanticDedupCosineThreshold},i=${interferenceCosineThreshold})`,
    );
  }
  // G3 (testing effect): retrieval reaffirms durability — recalled facts resist
  // archival via lastRecalledAt + FSRS stability growth. Off by default.
  if (on("ZENBRAIN_RECALL_STABILITY")) {
    longTerm.retrievalStabilityEnabled = true;
    flags.push("recall-stability");
  }
  // G1: generative reflection — synthesize higher-order insights at the epoch
  // boundary and inject them via the insight retrieval tier. Off by default.
  if (on("ZENBRAIN_REFLECTION")) {
    reflection = true;
    flags.push("reflection");
  }
  // QW-C (2026-10-11): evidence-conditioned second retrieval round — when the
  // query's entity/time anchors are missing from the result packet, one
  // drill round re-queries with expansion terms drawn from the top retrieved
  // facts. Measure the before/after with the QW-B miss attribution.
  if (on("ZENBRAIN_EVIDENCE_DRILL")) {
    retrieval.evidenceDrillRounds = 1;
    flags.push("evidence-drill");
  }

  return {
    scoring,
    hebbian,
    retrieval,
    longTerm,
    interferenceCosineThreshold,
    reflection,
    useQueryEmbedding,
    label: flags.length > 0 ? flags.join("+") : "full",
  };
}

// ---- engine plumbing -------------------------------------------------------

function parseHaystackDate(s: string | undefined): number {
  if (!s) {
    return Date.now();
  }
  const m = /^(\d{4})\/(\d{2})\/(\d{2})\s+\([A-Za-z]+\)\s+(\d{1,2}):(\d{2})/.exec(s);
  return m
    ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
    : Date.now();
}

// Convert a LongMemEval turn to the exact AgentMessage shape compaction already
// ingests (see claude-code-transcript.ts): user content is a string, assistant
// content is a text-part array. Backdate timestamps so FSRS/recency reflect when
// things were said, not now.
function toAgentMessage(turn: LmeTurn, timestamp: number): unknown {
  if (turn.role === "assistant") {
    return { role: "assistant", content: [{ type: "text", text: turn.content }], timestamp };
  }
  return { role: "user", content: turn.content, timestamp };
}

async function resolveZaiKey(): Promise<string> {
  const fromEnv = process.env.ZAI_API_KEY ?? process.env.Z_AI_API_KEY;
  if (fromEnv) {
    return fromEnv;
  }
  const authPath = path.join(HOME, ".openclaw/agents/main/agent/auth-profiles.json");
  const json = JSON.parse(await readFile(authPath, "utf8")) as {
    profiles?: Record<string, { key?: string }>;
  };
  const key = json.profiles?.["zai:default"]?.key;
  if (!key) {
    throw new Error(`No zai key in env or ${authPath}`);
  }
  return key;
}

async function resolveEmbeddingProvider(enabled: boolean): Promise<EmbeddingProvider | undefined> {
  if (!enabled) {
    return undefined;
  }
  const embed = async (text: string): Promise<number[]> => {
    const resp = await fetch(`${OLLAMA_URL}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: EMBED_MODEL, prompt: text }),
    });
    if (!resp.ok) {
      throw new Error(`ollama HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as { embedding?: number[] };
    if (!Array.isArray(json.embedding)) {
      throw new Error("ollama returned no embedding");
    }
    return json.embedding;
  };
  try {
    await embed("probe");
  } catch (err) {
    console.log(`embeddings: unavailable (${(err as Error).message}) — running lexical-only`);
    return undefined;
  }
  return { embed, embedBatch: (texts) => Promise.all(texts.map(embed)) };
}

function parseAnswer(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    const m = /^answer\s*:\s*(.*)$/i.exec(line);
    if (m) {
      return m[1]?.trim() ?? "";
    }
  }
  return lines[lines.length - 1] ?? "";
}

// Diagnostic: does the gold answer appear as a contiguous span in the packed context?
// Normalises case and strips surrounding whitespace.  Numbers are matched both as-is
// and with comma / space normalisation so "1,234" and "1234" are equivalent.
function checkAnswerInContext(answer: string | number, context: string): boolean {
  const normCtx = context.toLowerCase();
  const raw = String(answer).trim().toLowerCase();
  if (normCtx.includes(raw)) return true;
  // Normalise "1,234" -> "1234" for numeric answers.
  const stripped = raw.replace(/[,\s]/g, "");
  if (normCtx.includes(stripped)) return true;
  return false;
}

type QResult = {
  question_id: string;
  question_type: string;
  hypothesis: string;
  ground_truth: string;
  exact_hit: boolean;
  /** Whether the gold answer appears verbatim in the packed retrieved context (diagnostic). */
  answer_in_context: boolean;
  /** The full injected retrieval packet (memory section) — logged to packet-engine-*.jsonl so the scorer can attribute misses to retrieval vs reader. */
  packet: string;
  /** QW1 (2026-11-14): gold-evidence admission decomposition for this packet. */
  slate_completeness?: ReturnType<typeof classifySlateCompleteness>;
  /**
   * QW3 (2026-12-26, "Good Readers Can Be Poor Writers"): store facts that
   * survived from the gold evidence sessions — what extraction/consolidation
   * actually WROTE — recorded so the scorer's writer-fidelity lane can judge
   * the writer side independently of response recall. Empty array = nothing
   * from the gold sessions survived (writer-miss by construction); absent =
   * the question carries no injection ids (no exact gold session set).
   */
  store_facts?: string[];
  retrieved: number;
  memory_chars: number;
  /** REMORY compaction proxy metrics over the replayed haystack log (QW2, 2026-10-09). */
  proxy?: ReturnType<typeof computeCompactionProxyMetrics>;
  /** Token usage for this question (prompt + completion). */
  token_usage?: { promptTokens: number; completionTokens: number };
  error?: string;
};

// Ingestion phase (arm-independent → cacheable): compactSession over every
// session, NO consolidation. Consolidation is arm-dependent (G1/G2/G3) so it
// runs in the per-arm phase, not here.
async function ingestSessions(
  storage: Storage,
  state: L3State,
  q: LmeQuestion,
  sessionDates: number[],
  deps: {
    caller: ReturnType<typeof createGlmCaller>;
    embeddingProvider: EmbeddingProvider | undefined;
  },
): Promise<void> {
  const buffer = new IngestBuffer();
  for (let s = 0; s < q.haystack_sessions.length; s += 1) {
    const sessionId = `s${s}`;
    const ts = sessionDates[s] ?? Date.now();
    const flush = async (): Promise<void> => {
      await compactSession({
        sessionId,
        buffer,
        storage,
        caller: deps.caller,
        state,
        now: ts,
        embeddingProvider: deps.embeddingProvider,
      });
    };
    const session = q.haystack_sessions[s];
    if (!session) {
      continue;
    }
    for (const turn of session) {
      buffer.push(sessionId, toAgentMessage(turn, ts) as never);
      if (buffer.tokens(sessionId) >= BATCH_TOKENS) {
        await flush();
      }
    }
    await flush();
  }
}

// QW1 (2026-11-14): every session that still has retrievable facts in the
// store (L2 chunk prose + typed facts, plus long-term typed provenance).
// Admission-into-packet vs presence-here separates top-K window loss
// (window-overflow) from compaction/consolidation loss (retrieval-miss).
// L1 archive presence carries no signal — every haystack session is ingested.
async function collectStoreSessions(storage: Storage): Promise<Set<string>> {
  const sessions = new Set<string>();
  for (const p of await storage.listL2ChunkPaths()) {
    const doc = await storage.readL2ChunkAtPath(p);
    if (!doc) {
      continue;
    }
    for (const f of doc.frontmatter.facts) {
      if (f.sessionId) {
        sessions.add(f.sessionId);
      }
    }
    for (const t of doc.frontmatter.typedFacts ?? []) {
      if (t.sessionId) {
        sessions.add(t.sessionId);
      }
    }
  }
  const ltt = await storage.readLongTermTyped();
  for (const f of ltt.facts) {
    if (f.provenance?.sessionId) {
      sessions.add(f.provenance.sessionId);
    }
  }
  return sessions;
}

// QW3 (2026-12-26, finding 3 "Good Readers Can Be Poor Writers"): the
// writer-side store contents for one question — facts (prose + typed, across
// every store surface) whose provenance session is a gold evidence session,
// i.e. what extraction/promote() actually wrote from the evidence the gold
// answer rests on. Rendered as short judge-readable lines, deduped, capped
// to bound the scorer payload.
async function collectGoldSessionStoreFacts(
  storage: Storage,
  goldSessions: ReadonlySet<string>,
  maxFacts = 40,
): Promise<string[]> {
  const lines: string[] = [];
  const seen = new Set<string>();
  const push = (sessionId: string | undefined, line: string) => {
    if (!sessionId || !goldSessions.has(sessionId) || lines.length >= maxFacts) {
      return;
    }
    const text = line.trim();
    if (!text || seen.has(text)) {
      return;
    }
    seen.add(text);
    lines.push(text);
  };
  for (const p of await storage.listL2ChunkPaths()) {
    const doc = await storage.readL2ChunkAtPath(p);
    if (!doc) {
      continue;
    }
    for (const f of doc.frontmatter.facts) {
      push(f.sessionId, f.text);
    }
    for (const t of doc.frontmatter.typedFacts ?? []) {
      push(t.sessionId, `${t.slot} = ${t.value}`);
    }
  }
  const ltt = await storage.readLongTermTyped();
  for (const f of ltt.facts) {
    push(f.provenance?.sessionId, `${f.slot} = ${f.value}`);
  }
  return lines;
}

async function runQuestion(
  q: LmeQuestion,
  deps: {
    apiKey: string;
    caller: ReturnType<typeof createGlmCaller>;
    embeddingProvider: EmbeddingProvider | undefined;
    ablation: Ablation;
    costTracker: { promptTokens: number; completionTokens: number };
  },
): Promise<QResult> {
  const work = await mkdtemp(path.join(os.tmpdir(), "lme-eng-"));
  const tokenBefore = {
    promptTokens: deps.costTracker.promptTokens,
    completionTokens: deps.costTracker.completionTokens,
  };
  try {
    const sessionDates = q.haystack_sessions.map((_, i) =>
      parseHaystackDate(q.haystack_dates?.[i]),
    );
    const lastTs =
      sessionDates.length > 0 ? Math.max(...sessionDates) : parseHaystackDate(q.question_date);

    // --- ingestion phase (cached when --cache is set) ---
    if (CACHE_DIR) {
      const cacheQ = path.join(CACHE_DIR, q.question_id.replace(/[^a-zA-Z0-9_-]/g, "_"));
      const marker = path.join(cacheQ, ".ingested");
      const cached = await readFile(marker, "utf8").then(
        () => true,
        () => false,
      );
      if (!cached) {
        const cs = Storage.fromWorkspace(cacheQ);
        await cs.ensureLayout();
        const cstate = await cs.readState();
        cstate.agentId = "eval";
        await ingestSessions(cs, cstate, q, sessionDates, deps);
        await cs.writeState(cstate);
        cs.close();
        await writeFile(marker, String(lastTs));
      }
      await cp(path.join(cacheQ, ".openclaw"), path.join(work, ".openclaw"), { recursive: true });
    } else {
      const is = Storage.fromWorkspace(work);
      await is.ensureLayout();
      const istate = await is.readState();
      istate.agentId = "eval";
      await ingestSessions(is, istate, q, sessionDates, deps);
      await is.writeState(istate);
      is.close();
    }

    // --- per-arm phase: consolidate (arm config) + retrieve + answer ---
    const storage = Storage.fromWorkspace(work);
    await storage.ensureLayout();
    const state = await storage.readState();
    if (state.agentId === null) {
      state.agentId = "eval";
    }

    await consolidateLongTerm({
      storage,
      agentId: state.agentId,
      now: lastTs,
      workspaceDir: work,
      embeddingProvider: deps.embeddingProvider,
      longTermConfig: deps.ablation.longTerm,
    });
    const ltt = await consolidateLongTermTyped({ storage, agentId: state.agentId, now: lastTs });
    // Cross-brain only on typed activity (mirrors the engine); prose interference always.
    if (ltt.promotedCount + ltt.supersededCount > 0) {
      await reconcileCrossBrain({
        storage,
        caller: deps.caller,
        agentId: state.agentId,
        now: lastTs,
      });
    }
    await reconcileProseInterference({
      storage,
      agentId: state.agentId,
      now: lastTs,
      interferenceCosineThreshold: deps.ablation.interferenceCosineThreshold,
    });
    if (deps.ablation.reflection) {
      await reflectAndStore({
        storage,
        caller: deps.caller,
        agentId: state.agentId,
        now: lastTs,
        config: { ...DEFAULT_REFLECTION_CONFIG, enabled: true },
      });
    }

    const questionTime = parseHaystackDate(q.question_date);
    const queryEmbedding =
      deps.ablation.useQueryEmbedding && deps.embeddingProvider
        ? await deps.embeddingProvider.embed(q.question)
        : undefined;
    const top = await retrieveTopK({
      query: q.question,
      storage,
      topK: TOP_K,
      now: questionTime,
      config: deps.ablation.scoring,
      retrievalConfig: deps.ablation.retrieval,
      hebbianConfig: deps.ablation.hebbian,
      queryEmbedding,
      skillForgeDir: SKILLFORGE,
    });
    const memorySection = formatMemorySection(top.facts, { now: questionTime });
    // QW1 (2026-11-14): slate completeness — which gold evidence sessions made
    // it into the admitted packet, which survive in the store but missed the
    // top-K window, which never survived compaction/consolidation at all.
    const answerInContext = checkAnswerInContext(q.answer, memorySection);
    const admittedSessions = new Set(
      top.facts.map((r) => r.fact.sessionId).filter((s): s is string => typeof s === "string"),
    );
    const storeSessions = await collectStoreSessions(storage);
    const goldSessions = (q.question_answer_injection_ids ?? []).map((i) => `s${i}`);
    const slate = classifySlateCompleteness({
      goldSessions,
      admittedSessions,
      storeSessions,
      answerInContext,
    });
    // QW3 (2026-12-26): writer-side payload — store facts surviving from the
    // gold evidence sessions (undefined when the question has no injection
    // ids, so the scorer's writer lane skips those questions).
    const storeFacts =
      goldSessions.length > 0
        ? await collectGoldSessionStoreFacts(storage, new Set(goldSessions))
        : undefined;
    const userPrompt = `<memory>\n${memorySection || "(no facts retrieved)"}\n</memory>\n\nQuestion: ${q.question}`;
    const rawAnswer = await deps.caller({
      systemPrompt: ANSWER_SYSTEM_PROMPT,
      userPrompt,
      thinking: false,
    });
    const hypothesis = parseAnswer(rawAnswer.replace(/^```[\s\S]*?\n|```$/g, "").trim());
    storage.close();

    return {
      question_id: q.question_id,
      question_type: q.question_type,
      hypothesis,
      ground_truth: String(q.answer),
      exact_hit: hypothesis.toLowerCase().includes(String(q.answer).toLowerCase()),
      answer_in_context: answerInContext,
      packet: memorySection,
      slate_completeness: slate,
      ...(storeFacts ? { store_facts: storeFacts } : {}),
      retrieved: top.facts.length,
      memory_chars: memorySection.length,
      proxy: computeCompactionProxyMetrics(q.haystack_sessions.flat() as never),
      token_usage: {
        promptTokens: deps.costTracker.promptTokens - tokenBefore.promptTokens,
        completionTokens: deps.costTracker.completionTokens - tokenBefore.completionTokens,
      },
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function selectQuestions(oracle: LmeQuestion[]): LmeQuestion[] {
  if (STRATIFIED !== null) {
    return QUESTION_TYPES.flatMap((t) =>
      oracle.filter((q) => q.question_type === t).slice(0, STRATIFIED),
    );
  }
  return oracle.filter((q) => q.question_type === TYPE).slice(0, LIMIT);
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) {
        return;
      }
      const item = items[idx];
      if (item === undefined) {
        continue;
      }
      results[idx] = await fn(item);
      process.stdout.write(`\r  progress: ${++done}/${items.length} `);
    }
  });
  await Promise.all(workers);
  process.stdout.write("\n");
  return results;
}

async function main(): Promise<void> {
  const ablation = resolveAblation();
  console.log(`# LongMemEval (REAL ENGINE) — ablation: ${ablation.label}, topK=${TOP_K}`);

  const oracle = JSON.parse(await readFile(ORACLE_PATH, "utf8")) as LmeQuestion[];
  const selected = selectQuestions(oracle);
  console.log(
    `Selected ${selected.length} questions ${STRATIFIED ? `(${STRATIFIED}/type)` : `(${TYPE})`}, concurrency=${CONCURRENCY}`,
  );

  const apiKey = await resolveZaiKey();
  // Eval shares the Z.ai key with the live gateway. Two defenses: a proactive
  // min-gap so the batch never bursts into the shared per-minute limit, plus an
  // aggressive retry budget (~10 attempts, up to 60s spacing) to ride out any
  // residual contention. The throttle prevents 429s; the retry survives them.
  // Set ZENBRAIN_MIN_INTERVAL_MS=0 to disable pacing when the key is dedicated
  // (e.g. the gateway is paused) so the run isn't throttle-bound to ~1 call/sec.
  const minIntervalMs = Number(process.env.ZENBRAIN_MIN_INTERVAL_MS ?? 1000);
  // Shared cost tracker — accumulates token usage across all LLM calls in this
  // run (per arm/seed). Per-question deltas are computed by snapshoting in
  // runQuestion. JS is single-threaded so the counter is race-free even with
  // concurrency > 1 (callbacks fire between awaits).
  const costTracker = { promptTokens: 0, completionTokens: 0 };
  const onUsage: UsageCallback = (u) => {
    costTracker.promptTokens += u.promptTokens;
    costTracker.completionTokens += u.completionTokens;
  };
  // Optional non-GLM answer model (e.g. kimi via Moonshot) for cross-model
  // robustness: EVAL_LLM_BASE_URL + EVAL_LLM_MODEL + EVAL_LLM_API_KEY. Defaults
  // to the Z.ai/GLM caller. The base URL drives the z.ai-only `thinking` gate.
  const evalKey = process.env.EVAL_LLM_API_KEY;
  // EVAL_LLM_API=anthropic-messages routes to the Anthropic caller (e.g.
  // kimi-for-coding via api.kimi.com/coding); otherwise the OpenAI/GLM caller.
  const caller =
    process.env.EVAL_LLM_API === "anthropic-messages"
      ? createAnthropicCaller({
          apiKey: evalKey ?? apiKey,
          baseUrl: process.env.EVAL_LLM_BASE_URL ?? "",
          model: process.env.EVAL_LLM_MODEL ?? "",
          minIntervalMs,
          maxRetries: 10,
          maxBackoffMs: 60_000,
          onUsage,
        })
      : createGlmCaller({
          apiKey: evalKey ?? apiKey,
          baseUrl: process.env.EVAL_LLM_BASE_URL,
          model: process.env.EVAL_LLM_MODEL,
          minIntervalMs,
          maxRetries: 10,
          maxBackoffMs: 60_000,
          onUsage,
        });
  const embeddingProvider = await resolveEmbeddingProvider(ablation.useQueryEmbedding);

  const t0 = Date.now();
  const results = await runWithConcurrency(selected, CONCURRENCY, (q) =>
    runQuestion(q, { apiKey, caller, embeddingProvider, ablation, costTracker }).catch(
      (e: unknown): QResult => {
        // Surface swallowed per-question failures; a silent "" answer otherwise
        // masks code crashes (e.g. a broken ablation path) as judged misses.
        const err = e instanceof Error ? e : new Error(String(e));
        console.error(`\n  [error] ${q.question_id}: ${err.stack ?? err.message}`);
        return {
          question_id: q.question_id,
          question_type: q.question_type,
          hypothesis: "",
          ground_truth: String(q.answer),
          exact_hit: false,
          answer_in_context: false,
          packet: "",
          retrieved: 0,
          memory_chars: 0,
          error: err.message,
        };
      },
    ),
  );
  const elapsedMin = ((Date.now() - t0) / 60000).toFixed(1);
  const totalPrompt = costTracker.promptTokens;
  const totalCompletion = costTracker.completionTokens;
  const totalTokens = totalPrompt + totalCompletion;
  // Simple cost estimate; override via env. Rates are per-1M tokens.
  const inputRate = Number(process.env.ZENBRAIN_COST_INPUT_PER_1M ?? 0.5);
  const outputRate = Number(process.env.ZENBRAIN_COST_OUTPUT_PER_1M ?? 0.5);
  const estimatedCostUsd = (totalPrompt * inputRate + totalCompletion * outputRate) / 1_000_000;

  const byType: Record<string, { total: number; hits: number; aic: number; errors: number }> = {};
  for (const r of results) {
    const b = (byType[r.question_type] ??= { total: 0, hits: 0, aic: 0, errors: 0 });
    b.total += 1;
    if (r.exact_hit) {
      b.hits += 1;
    }
    if (r.answer_in_context) {
      b.aic += 1;
    }
    if (r.error) {
      b.errors += 1;
    }
  }

  console.log(`\n=== Per-type (exact-match presence; run score-longmemeval.mjs for judge) ===`);
  for (const t of QUESTION_TYPES) {
    const b = byType[t];
    if (b) {
      const pct = b.total > 0 ? Math.round((b.hits / b.total) * 100) : 0;
      const aicPct = b.total > 0 ? Math.round((b.aic / b.total) * 100) : 0;
      console.log(
        `  ${t.padEnd(28)} ${b.hits}/${b.total} (${pct}%)  AIC:${b.aic}/${b.total} (${aicPct}%)${b.errors ? ` [${b.errors} err]` : ""}`,
      );
    }
  }
  const hits = results.filter((r) => r.exact_hit).length;
  const aicHits = results.filter((r) => r.answer_in_context).length;
  const avgRetrieved = (results.reduce((s, r) => s + r.retrieved, 0) / results.length).toFixed(1);
  const avgMemChars = Math.round(results.reduce((s, r) => s + r.memory_chars, 0) / results.length);
  // REMORY proxy totals across questions (zeros for tool-free LongMemEval haystacks;
  // live signal when the harness replays tool-bearing agent traces).
  const proxyTotals = sumCompactionProxyMetrics(results.flatMap((r) => (r.proxy ? [r.proxy] : [])));
  console.log(
    `  ${"OVERALL".padEnd(28)} ${hits}/${results.length} (${Math.round((hits / results.length) * 100)}%)  AIC:${aicHits}/${results.length} (${Math.round((aicHits / results.length) * 100)}%)`,
  );
  console.log(
    `  wall-clock ${elapsedMin}min · avg facts/q ${avgRetrieved} · avg memory ~${avgMemChars} chars (≈context budget — match across ablations)`,
  );
  console.log(
    `  tokens: ${totalTokens} (in ${totalPrompt} / out ${totalCompletion}) · est cost $${estimatedCostUsd.toFixed(4)}`,
  );
  // Deliberately not `type hits/total (pct%)` shaped — optimize-weights.ts parses that pattern.
  console.log(
    `  proxy metrics: ${proxyTotals.toolMessages} tool msgs, ${proxyTotals.repeatedToolOutputs} repeated outputs (rate ${proxyTotals.repeatedToolOutputRate.toFixed(3)}), ${proxyTotals.toolErrors} tool errors (rate ${proxyTotals.toolErrorRate.toFixed(3)})`,
  );

  const tag =
    (STRATIFIED ? `stratified${STRATIFIED}` : `${TYPE}-n${selected.length}`) +
    `__${ablation.label}__k${TOP_K}`;
  const outDir = path.dirname(ORACLE_PATH);
  const hypoPath = path.join(outDir, `hypothesis-engine-${tag}.jsonl`);
  await writeFile(
    hypoPath,
    results
      .map((r) => JSON.stringify({ question_id: r.question_id, hypothesis: r.hypothesis }))
      .join("\n") + "\n",
  );
  // Per-question retrieval packet (the exact memory section the answerer saw),
  // consumed by score-longmemeval.mjs to split judged misses into retrieval-miss
  // (evidence never reached the reader) vs reader-miss (evidence was there).
  const packetPath = path.join(outDir, `packet-engine-${tag}.jsonl`);
  await writeFile(
    packetPath,
    results
      .map((r) =>
        JSON.stringify({
          question_id: r.question_id,
          question_type: r.question_type,
          packet: r.packet,
          slate_completeness: r.slate_completeness,
          store_facts: r.store_facts,
        }),
      )
      .join("\n") + "\n",
  );
  const metaPath = path.join(outDir, `runmeta-engine-${tag}.json`);
  await writeFile(
    metaPath,
    JSON.stringify(
      {
        ablation: ablation.label,
        scoring: ablation.scoring,
        hebbian: ablation.hebbian,
        retrieval: ablation.retrieval,
        longTerm: ablation.longTerm,
        interferenceCosineThreshold: ablation.interferenceCosineThreshold,
        topK: TOP_K,
        selected: selected.length,
        byType,
        overall: { hits, aic: aicHits, total: results.length },
        avgRetrieved: Number(avgRetrieved),
        avgMemChars,
        proxyMetrics: proxyTotals,
        wallClockMin: Number(elapsedMin),
        cost_breakdown: {
          promptTokens: totalPrompt,
          completionTokens: totalCompletion,
          totalTokens,
          estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
          inputRatePer1M: inputRate,
          outputRatePer1M: outputRate,
        },
      },
      null,
      2,
    ),
  );
  console.log(`\nWrote ${hypoPath}\n      ${metaPath}\n      ${packetPath}`);
  console.log(`Judge:  node extensions/memory-l3/scripts/score-longmemeval.mjs ${hypoPath}`);
}

main().catch((e: unknown) => {
  console.error(`FATAL: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exitCode = 1;
});
