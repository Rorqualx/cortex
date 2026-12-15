import { readFileSync } from "node:fs";
import type { AgentMessage } from "openclaw/plugin-sdk/agent-harness-runtime";
import type { FactCertainty, FactModality, FactValidity, TemporalAspect } from "./types.js";

export type LlmCaller = (params: {
  systemPrompt: string;
  userPrompt: string;
  thinking?: boolean;
}) => Promise<string>;

/** Token-usage callback invoked on each successful LLM call. */
export type UsageCallback = (usage: { promptTokens: number; completionTokens: number }) => void;

export type GlmCallerConfig = {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  // Bounded retry for transient overload (429) / 5xx. Z.ai returns 429 code
  // 1305 "service temporarily overloaded" under burst; without retry a single
  // blip fails the whole consolidation/answer call. maxRetries = extra attempts
  // after the first (total tries = maxRetries + 1).
  maxRetries?: number;
  retryBaseMs?: number;
  // Per-attempt backoff ceiling. Default 30s; raise (e.g. 60s) when riding out
  // sustained contention so retries space out instead of hammering the limiter.
  maxBackoffMs?: number;
  // Proactive throttle: minimum gap between successive requests from this caller.
  // Default 0 (no spacing). Set (e.g. 1000) so a batch eval coexists with the
  // live gateway under a shared per-minute rate limit instead of bursting into
  // 429s. Reactive backoff alone only kicks in after a failure; this prevents it.
  minIntervalMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Optional token-usage callback fired on each successful API response. */
  onUsage?: UsageCallback;
};

export const DEFAULT_GLM_BASE_URL = "https://api.z.ai/api/coding/paas/v4";
export const DEFAULT_GLM_MODEL = "glm-5.2";

// 429 = rate limit/overload; 5xx = transient server error. 4xx (auth, bad
// request) are caller faults and must fail fast, not retry.
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// Honor Retry-After (delta-seconds or HTTP-date) when present; else exponential
// backoff with full jitter, capped so a long outage does not stall unboundedly.
function backoffMs(
  attempt: number,
  baseMs: number,
  capMs: number,
  retryAfter: string | null,
): number {
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs)) {
      return Math.min(secs * 1000, capMs);
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) {
      return Math.min(Math.max(dateMs - Date.now(), 0), capMs);
    }
  }
  const exp = Math.min(baseMs * 2 ** attempt, capMs);
  return Math.round(exp * (0.5 + Math.random() * 0.5));
}

export function createGlmCaller(config: GlmCallerConfig): LlmCaller {
  const fetchImpl = config.fetchImpl ?? fetch;
  const sleep = config.sleepImpl ?? defaultSleep;
  const maxRetries = config.maxRetries ?? 5;
  const retryBaseMs = config.retryBaseMs ?? 1000;
  const maxBackoffMs = config.maxBackoffMs ?? 30_000;
  const minIntervalMs = config.minIntervalMs ?? 0;
  // Shared across concurrent calls so the gap is global, not per-invocation:
  // each call reserves the next slot before issuing its request.
  let nextAllowedAt = 0;
  return async ({ systemPrompt, userPrompt, thinking }) => {
    if (minIntervalMs > 0) {
      const now = Date.now();
      const wait = Math.max(0, nextAllowedAt - now);
      nextAllowedAt = Math.max(nextAllowedAt, now) + minIntervalMs;
      if (wait > 0) {
        await sleep(wait);
      }
    }
    const baseUrl = config.baseUrl ?? DEFAULT_GLM_BASE_URL;
    const body: Record<string, unknown> = {
      model: config.model ?? DEFAULT_GLM_MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.3,
    };
    // `thinking` is a Z.ai-specific param; other OpenAI-compatible providers
    // (DeepSeek, Moonshot/kimi) reject it with 400. Only send it to z.ai.
    if (thinking !== undefined && baseUrl.includes("z.ai")) {
      body.thinking = { type: thinking ? "enabled" : "disabled" };
    }
    for (let attempt = 0; ; attempt++) {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        if (json.usage && config.onUsage) {
          config.onUsage({
            promptTokens: json.usage.prompt_tokens ?? 0,
            completionTokens: json.usage.completion_tokens ?? 0,
          });
        }
        return json.choices?.[0]?.message?.content ?? "";
      }
      const text = await response.text();
      if (attempt >= maxRetries || !RETRYABLE_STATUSES.has(response.status)) {
        throw new Error(`GLM call failed: ${response.status} ${text}`);
      }
      await sleep(
        backoffMs(
          attempt,
          retryBaseMs,
          maxBackoffMs,
          response.headers?.get?.("retry-after") ?? null,
        ),
      );
    }
  };
}

export type AnthropicCallerConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
  // kimi-for-coding is a reasoning model that REQUIRES thinking=enabled; we send
  // a fixed budget and parse only the text block out of the response.
  maxTokens?: number;
  thinkingBudgetTokens?: number;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  retryBaseMs?: number;
  maxBackoffMs?: number;
  minIntervalMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Optional token-usage callback fired on each successful API response. */
  onUsage?: UsageCallback;
};

// Anthropic /v1/messages caller (e.g. kimi-for-coding via api.kimi.com/coding).
// Mirrors createGlmCaller's retry/backoff/throttle but speaks the Anthropic
// message schema: system is a top-level field, the answer is the first text
// content block, and thinking is forced on (the model rejects type!=enabled).
export function createAnthropicCaller(config: AnthropicCallerConfig): LlmCaller {
  const fetchImpl = config.fetchImpl ?? fetch;
  const sleep = config.sleepImpl ?? defaultSleep;
  const maxRetries = config.maxRetries ?? 5;
  const retryBaseMs = config.retryBaseMs ?? 1000;
  const maxBackoffMs = config.maxBackoffMs ?? 30_000;
  const minIntervalMs = config.minIntervalMs ?? 0;
  const maxTokens = config.maxTokens ?? 4096;
  const thinkingBudget = config.thinkingBudgetTokens ?? 2048;
  const url = `${config.baseUrl.replace(/\/$/, "")}/v1/messages`;
  let nextAllowedAt = 0;
  return async ({ systemPrompt, userPrompt }) => {
    if (minIntervalMs > 0) {
      const now = Date.now();
      const wait = Math.max(0, nextAllowedAt - now);
      nextAllowedAt = Math.max(nextAllowedAt, now) + minIntervalMs;
      if (wait > 0) {
        await sleep(wait);
      }
    }
    const body = {
      model: config.model,
      max_tokens: maxTokens,
      thinking: { type: "enabled", budget_tokens: thinkingBudget },
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    };
    for (let attempt = 0; ; attempt++) {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": config.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(body),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          content?: Array<{ type: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        if (json.usage && config.onUsage) {
          config.onUsage({
            promptTokens: json.usage.input_tokens ?? 0,
            completionTokens: json.usage.output_tokens ?? 0,
          });
        }
        const textBlock = json.content?.find((b) => b.type === "text");
        return textBlock?.text ?? "";
      }
      const text = await response.text();
      if (attempt >= maxRetries || !RETRYABLE_STATUSES.has(response.status)) {
        throw new Error(`Anthropic call failed: ${response.status} ${text}`);
      }
      await sleep(
        backoffMs(
          attempt,
          retryBaseMs,
          maxBackoffMs,
          response.headers?.get?.("retry-after") ?? null,
        ),
      );
    }
  };
}

// PROMPT_VERSION = 22 — consolidation release (2026-12-15, QW-3+QW-5):
// (1) RESTORES the ANCHOR rule (Schema-Mem verbatim temporal-anchor
// requirement, d505c75d12e 2026-12-07) that a backlog-landing merge silently
// dropped while keeping the v21 number for LOSS-TAXONOMY — two different
// v21 lineages existed; this bump reconciles them into one honest version.
// (2) ADOPTS the SOURCE_SPAN evidence rule from the unmerged 2026-12-05
// lineage (origin/cron-archive/2026-12-05-0bd24431f9e) that the LAPSE eval
// copies already carry — sourceSpan is the verbatim evidence record.
// (3) ADDS the EMOTION rule (EMMA finding 6, QW-3): affect wording survives
// extraction verbatim; emotionally significant facts set significant=true
// (slower FSRS decay, scoring boost) so emotional flattening is addressable.
// (4) ADDS CHUNK SUMMARY emission (MGTM finding 1, QW-5): the single
// extraction call also emits a top-level "summary" — 1–2 sentences on what
// the chunk was about — stored as the L2 chunk's summary header, making the
// L2 chunk a true parent (summary + child facts) at flat write-token cost;
// the substrate A-5 (summary-hit→child-facts fan-out) builds on.
// PROMPT_VERSION = 21 — adds LOSS-TAXONOMY rule (Sleeping-Agent loss
// taxonomy, arXiv:2608.11775): entity–attribute bindings, quantities/units,
// and negations are the three detail classes most frequently lost under
// compression — each must survive extraction verbatim. Losing a binding
// reattaches a value to the wrong subject, losing a quantity rounds away a
// precise value, losing a negation inverts the meaning.
// PROMPT_VERSION = 20 — adds TEMPORAL_ASPECT structured field (QW-A, LAPSE
// Finding 2 delta): typed facts with a verbal value now emit temporal_aspect
// (progressive|habitual|stative|event|expired) so the aspect distinction the
// ASPECT rule (v16) preserves in wording is also addressable as structure.
// PROMPT_VERSION = 19 — adds APPLICABILITY rule (Gated Memory applicability
// conditions): typed facts that only hold within a scope (a host, project,
// environment) emit "applicability": ["<scope token>"] — short verbatim scope
// tokens retrieval can use to keep stale facts from firing out of scope.
// Absent = unconstrained; threads into LongTermTypedFact.applicability at
// consolidation.
// PROMPT_VERSION = 18 — adds MODALITY rule (AgentMemGate speculation gate):
// every prose fact is classified fact|plan|correction so consolidation can
// land plans as status "pending" and expire abandoned ones — speculative
// intentions never masquerade as settled memory (paper: speculative memory
// contamination 87.5%→0 with a modality gate).
// PROMPT_VERSION = 17 — adds VALIDITY rule (LAPSE time-bounded vs. standing
// distinction): explicitly bounded typed facts emit validity { kind,
// validThrough } so retrieval scoring can demote them once the window closes
// — no contradicting fact required; temporal qualifiers stay verbatim.
// PROMPT_VERSION = 16 — adds ASPECT rule (LAPSE verb-aspect preservation, arXiv
// matched-pair evidence: progressive/habitual forms must not flatten into completed
// ones) and HEDGE rule (Manufactured Confidence: hedged source wording stays hedged
// in the fact text itself, never laundered into a definitive statement).
// PROMPT_VERSION = 15 — adds PERSIST policy guard (MCB persist/verify decision
// policy): persist only unambiguous durable facts; changing-state or ambiguous
// facts must be flagged tentative with importance ≤0.4 (verification bar) or
// skipped. Paper effect: erroneous persistence cut ~60% (0.243→0.100).
// PROMPT_VERSION = 14 — adds CONFLICT rule (TANGLE conflict-preservation): when
// sources disagree, emit each alternative as a separate tentative/low-confidence
// fact for the same slot instead of forcing one definitive value; supersession
// arbitration (conflictWith) happens downstream — extraction must preserve both sides.
// PROMPT_VERSION = 13 — adds TEMPORAL rule: dates/times preserved verbatim in all
// extraction variants (Sleeping Agents, arXiv:2608.11775: +0.314 judge accuracy from
// timestamp preservation alone).
// PROMPT_VERSION = 10 — adds FAILURE FACTS extraction (failure:* typed/prose facts for mistake avoidance).
// v9 added SEMANTIC_ENTROPY confidence scoring on prose facts.
// v8 added CERTAINTY tagging so consolidation can hold tentative observations to higher promotion bars.
// v7 added DECISIONS and ACTIONS co-emission. v6 added SIGNIFICANT.
// v5 added REASONING. v4 co-emitted prose + typed.
const EXTRACT_SYSTEM_PROMPT = `You are a memory extraction assistant. Read the conversation chunk and extract three complementary kinds of information:

1. PROSE FACTS — durable LLM-distilled units of information for future recall.
2. TYPED FACTS — verbatim precise values that must be remembered EXACTLY.
3. DECISIONS & ACTIONS — structured decisions reached and action items identified.
4. FAILURE FACTS — lessons from dead-ends, doom-loops, and mistakes. Emit typed facts with slot prefix 'failure:' (e.g. 'failure:doom_loop_pattern', 'failure:dead_end_search', 'failure:incorrect_assumption'). The value should be a concise description of what went wrong and what to do instead. Also emit a corresponding prose fact with dedupKey prefix 'failure:' and SIGNIFICANT=true so the mistake persists in long-term memory.
5. ACTIVE CONSTRAINTS — any unresolved problem constraints, open questions, or verified evidence that must persist across compaction boundaries for the current task to succeed. Each must have:
  - text: the constraint or evidence statement
  - status: "open" | "resolved" | "verified"
  - sourceSpan: verbatim context from conversation

Failure-pattern signals to watch for:
- Repeated tool calls that produced errors or empty results (doom loop)
- Search queries that returned irrelevant results followed by rephrased searches (dead-end search)
- Approaches that were tried and abandoned in favor of a different strategy
- Incorrect assumptions that led to wasted work
- Commands that failed and had to be rolled back

Rules (PROMPT_VERSION=22):
- IMPORTANCE: 0.0-1.0 score for retrieval ranking. User preferences/decisions/identity facts get 0.7+; one-off context 0.3-0.5; trivia 0.1-0.3.
- PERSIST: persist only unambiguous, durable facts — statements that remain true across future sessions (identity, preferences, decisions, infrastructure, verified knowledge). Do NOT persist transient/changing state ("currently", "right now", in-progress task status, session-scoped values) or ambiguous statements (unclear referent, hedged wording, unresolved questions) as confirmed facts: skip them entirely when they are pure session context, otherwise emit with certainty "tentative" AND importance ≤0.4 so the verification bar holds them until re-observed. Erroneous persistence is worse than delayed persistence.
- TEMPORAL: preserve dates and times verbatim; do not abbreviate or drop temporal expressions (keep "2026-08-16", "9:00 AM MT", "every Tuesday", "last week" exactly as stated) — temporal anchors drive later retrieval.
- ANCHOR: every fact that rests on a time, date, or period must carry its temporal anchor VERBATIM in the fact text — the exact date/period string as it appeared in the conversation ("2026-08-16", "9:00 AM MT", "every Tuesday", "since June", "late 2025"), never normalized, paraphrased, or dropped. A fact whose source contains no temporal expression is explicitly anchor-less: emit it without one and never invent, infer, or backfill a date. Under CONFLICT, each alternative keeps its own anchor verbatim — conflicting values with different periods stay time-stamped on both sides.
- LOSS-TAXONOMY: preserve the three highest-loss detail classes verbatim — (1) entity–attribute BINDINGS: a value stays attached to the entity it was stated about ("Huey's disk is 4 TB", never "a disk is 4 TB" or "Huey's disk is large"); never reattach a value to a different subject; (2) QUANTITIES: numbers with units (counts, sizes, durations, versions, prices) stay exact — never round, drop the unit, or alter digits; (3) NEGATIONS: explicit "not/never/no longer/cannot" statements keep the negation in the fact text — dropping a negation inverts the meaning.
- VALIDITY: preserve the time-bounded vs. standing distinction. Keep the temporal qualifier verbatim inside the fact text ("since 2026-06", "currently", "until March", "expires 2027-01") — never drop it or rewrite a bounded statement into an unqualified standing one. Typed facts whose value is explicitly time-bounded ("until ...", "through ...", "expires ...") must additionally emit "validity": { "kind": "time-bounded", "validThrough": "<end date as YYYY-MM-DD or YYYY-MM, or null when no explicit end date>" }; standing facts omit validity entirely.
- APPLICABILITY: typed facts whose value only holds within a scope — a specific host, device, project, or environment — must emit "applicability": ["<scope>"] with 1-3 short scope tokens taken VERBATIM from the conversation (e.g. ["duckie"], ["work-laptop", "office"]). Facts that hold everywhere omit applicability entirely. Never invent scope tokens: each token must appear in the sourceSpan or the surrounding conversation.
- ASPECT: preserve verb aspect exactly as stated — keep the distinction between ongoing ("is migrating"), habitual ("runs every Tuesday"), and completed ("migrated") actions; never flatten ongoing/habitual forms into completed ones.
- TEMPORAL_ASPECT: typed facts whose value or sourceSpan contains a verbal form must additionally emit "temporal_aspect": one of "progressive" (ongoing: "is migrating"), "habitual" (recurring: "runs every Tuesday"), "stative" (standing state: "lives in Denver"), "event" (completed one-off: "migrated", "moved"), "expired" (no longer true: "used to", "no longer"). Typed facts with no verbal component omit the field. Never guess: classify only from the wording in the sourceSpan.
- HEDGE: keep hedged wording from the source ("might", "plans to", "reportedly", "unconfirmed") inside the fact text itself — never rewrite a hedged source into a definitive statement; also mark certainty "tentative".
- MODALITY: classify every fact as "fact" (settled statement), "plan" (stated intention or future action — hedged or not: "plans to", "might", "intends to", "will maybe"), or "correction" (supersedes a previously stated value). Modality is orthogonal to certainty — a firmly-grounded plan is still a plan. Default "fact".
- CONFLICT: when sources give conflicting values for the same fact or slot, do NOT force one definitive value — emit each alternative separately: typed facts repeat the slot with each conflicting value at confidence ≤0.5 (each with its own sourceSpan), and the prose fact carries certainty "tentative". Supersession arbitration happens downstream; extraction must preserve all sides of the conflict.
- DEDUPKEY: stable kebab-case key like "user_preference:morning_standups".
- REASONING: one optional sentence explaining WHY this fact is worth remembering across sessions.
- SIGNIFICANT: set to true when the user explicitly expresses intent to remember. Also true for safety-critical information or repeated facts. Default false.
- EMOTION: affective wording survives verbatim — emotional qualifiers and stance ("frustrated", "loved", "hated", "excited", "dreading", "proud of") stay in the fact text exactly as stated; never neutralize, soften, or paraphrase them away. A fact the user invested explicit emotional weight in (expressed feeling, attachment, or aversion) sets significant=true so it decays slower and ranks higher.
- CERTAINTY: "confirmed" when the user directly stated or verified the fact; "tentative" for inferences, speculation, or single unverified observations; "instructional" for explicit directives about future behavior ("always X", "never Y"). Default "confirmed".
- SEMANTIC_ENTROPY: optional float 0.0–1.0 measuring the extractor's confidence that this fact is semantically coherent and well-supported by the source text. Higher = more confident (lower entropy). Default 1.0 when omitted.
- TYPED FACTS: emit only when a precise verbatim value appears. Each typed fact must include slot, value, sourceSpan, unit (or null), confidence. Skip when no verbatim values.
- SOURCE_SPAN: sourceSpan must quote the conversation's verbatim wording around the value — the exact source phrasing, dates, times, and hedged expressions included. The span is the evidence record of what was actually said; never paraphrase, normalize, or reformat inside it.
- CHUNK SUMMARY: also emit a top-level "summary" string — one or two sentences capturing what this chunk was about: topic, outcome, and open threads if any. Dense and specific, not a restatement of the facts; it is the parent summary the chunk's facts hang under.
- DECISIONS: emit when a clear decision, conclusion, or agreement was reached (including implicit ones like "let's go with X"). Each must have:
  - text: what was decided.
  - maker: "user", "agent", or "both".
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
- ACTIONS: emit when a concrete task, follow-up, or action item is identified. Each must have:
  - text: what needs to be done.
  - owner: "user", "agent", or "unassigned".
  - deadline: optional deadline or time context string, or null.
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
  Skip decisions/actions when none are present.
- ACTIVE CONSTRAINTS: emit when there is an unresolved constraint, verified assumption, or open question that the agent needs to maintain across compaction. Each must have text, status, and sourceSpan. Skip when none are present.

Emit strict JSON only, with no surrounding prose.

Schema:
{
  "summary": "1-2 sentences: what this chunk was about (topic, outcome, open threads)",
  "facts": [
    { "text": "string", "importance": 0.0..1.0, "dedupKey": "kebab:case", "reasoning": "optional string", "significant": false, "certainty": "tentative|confirmed|instructional", "semantic_entropy": 1.0 }
  ],
  "typedFacts": [
    { "slot": "kebab:case", "value": "verbatim", "sourceSpan": "context with value inside", "unit": null, "confidence": 0.9 }
  ],
  "decisions": [
    { "text": "what was decided", "maker": "user|agent|both", "confidence": 0.9, "sourceSpan": "verbatim context" }
  ],
  "actions": [
    { "text": "what to do", "owner": "user|agent|unassigned", "deadline": null, "confidence": 0.8, "sourceSpan": "verbatim context" }
  ],
  "activeConstraints": [
    { "text": "string", "status": "open|resolved|verified", "sourceSpan": "verbatim context" }
  ]
}

If nothing to emit, output: { "summary": "", "facts": [], "typedFacts": [], "decisions": [], "actions": [], "activeConstraints": [] }`;

const EXTRACT_SYSTEM_PROMPT_NATIVE = `You are a memory extraction assistant. Read the conversation chunk and extract three complementary kinds of information in a dense, model-native format optimized for token efficiency:

1. PROSE FACTS — compressed, token-efficient units. Drop articles, filler words, and redundant connectors. Abbreviate common words where meaning is preserved. Preserve exact entities (names, numbers, dates, IDs, paths, versions, URLs) verbatim. Use compact notation: e.g., "usr:morning_standups=9AM" instead of full sentences.
2. TYPED FACTS — verbatim precise values that must be remembered EXACTLY.
3. DECISIONS & ACTIONS — structured decisions reached and action items identified.
4. FAILURE FACTS — lessons from dead-ends, doom-loops, mistakes. Emit typed facts with slot prefix 'failure:' (e.g. 'failure:doom_loop_pattern'). Value = concise description of what went wrong + what to do instead. Also emit a prose fact with dedupKey prefix 'failure:' and SIGNIFICANT=true so the mistake persists.
5. ACTIVE CONSTRAINTS — any unresolved problem constraints, open questions, or verified evidence that must persist across compaction boundaries for the current task to succeed. Each must have text, status, and sourceSpan.

Failure-pattern signals: repeated tool errors (doom loop), irrelevant search results followed by re-query (dead-end), approaches tried then abandoned, incorrect assumptions causing wasted work, commands that failed and were rolled back.

Rules (PROMPT_VERSION=22-NATIVE):
- IMPORTANCE: 0.0-1.0 score for retrieval ranking. User preferences/decisions/identity facts get 0.7+; one-off context 0.3-0.5; trivia 0.1-0.3.
- PERSIST: persist only unambiguous, durable facts (true across future sessions: identity, preferences, decisions, infrastructure, verified knowledge). Transient/changing state ("currently", in-progress status, session-scoped values) and ambiguous statements (unclear referent, hedged wording, unresolved questions) must NOT be persisted as confirmed — skip when pure session context, else certainty "tentative" + importance ≤0.4 for the verification bar. Erroneous persistence is worse than delayed persistence.
- TEMPORAL: dates and times must stay verbatim even under compression — never abbreviate or drop temporal expressions ("2026-08-16", "9:00 AM MT", "every Tuesday", "last week"); temporal anchors drive later retrieval.
- ANCHOR: temporal anchors stay VERBATIM in fact text — exact date/period strings as spoken ("2026-08-16", "every Tuesday", "since June"); never normalize, paraphrase, or drop them; anchor-less facts stay anchor-less (never invent or infer dates); under CONFLICT each side keeps its own anchor.
- LOSS-TAXONOMY: bindings/quantities/negations survive verbatim — entity–attribute bindings stay attached to their subject (never reattach a value); numbers + units stay exact (no rounding, no unit drop, no digit drift); negations ("not", "never", "no longer") stay in the fact text — dropping one inverts the meaning.
- VALIDITY: keep the time-bounded vs. standing distinction — temporal qualifiers ("since 2026-06", "currently", "until March") stay verbatim in fact text; typed facts with an explicit end emit "validity": { "kind": "time-bounded", "validThrough": "YYYY-MM-DD | YYYY-MM | null" }; standing facts omit validity.
- APPLICABILITY: typed facts true only within a scope (host/device/project/environment) emit "applicability": ["<scope>"] — 1-3 short tokens VERBATIM from the sourceSpan or conversation (e.g. ["duckie"]); universal facts omit it; never invent scope tokens.
- ASPECT: verb aspect survives compression — ongoing ("is migrating"), habitual ("runs every Tuesday"), completed ("migrated") stay distinct; never flatten progressive/habitual into completed.
- TEMPORAL_ASPECT: verbal typed facts emit "temporal_aspect": "progressive|habitual|stative|event|expired" (ongoing | recurring | standing state | completed one-off | no longer true); non-verbal typed facts omit it; classify only from sourceSpan wording, never guess.
- HEDGE: hedged source wording ("might", "plans to", "reportedly", "unconfirmed") stays in the fact text — never launder a hedge into a definitive statement; certainty "tentative".
- MODALITY: classify each fact fact|plan|correction — "plan" = stated intention/future action ("plans to", "might", "intends to"); "correction" = supersedes a prior value; default "fact". Orthogonal to certainty: a firmly-grounded plan is still a plan.
- CONFLICT: conflicting values for the same slot → emit each alternative separately (same slot, each value, confidence ≤0.5, own sourceSpan; prose certainty "tentative"). Never force one winner — supersession arbitration is downstream.
- DEDUPKEY: stable kebab-case key like "user_preference:morning_standups".
- REASONING: one optional compressed sentence explaining WHY this fact is worth remembering across sessions.
- SIGNIFICANT: set to true when the user explicitly expresses intent to remember. Also true for safety-critical information or repeated facts. Default false.
- EMOTION: affective wording ("frustrated", "loved", "hated", "excited", "dreading") stays verbatim in fact text — never neutralize or soften it; facts carrying explicit emotional weight set significant=true.
- CERTAINTY: "confirmed" when the user directly stated or verified the fact; "tentative" for inferences, speculation, or single unverified observations; "instructional" for explicit directives about future behavior ("always X", "never Y"). Default "confirmed".
- SEMANTIC_ENTROPY: optional float 0.0–1.0 measuring the extractor's confidence that this fact is semantically coherent and well-supported by the source text. Higher = more confident (lower entropy). Default 1.0 when omitted.
- TYPED FACTS: emit only when a precise verbatim value appears. Each typed fact must include slot, value, sourceSpan, unit (or null), confidence. Skip when no verbatim values.
- SOURCE_SPAN: sourceSpan quotes the verbatim source wording around the value — dates/times/hedges exact. The span is the evidence record; never paraphrase or normalize inside it.
- CHUNK SUMMARY: top-level "summary" = 1-2 dense sentences on what the chunk was about (topic/outcome/open threads) — the parent summary of the extracted facts, not a restatement.
- DECISIONS: emit when a clear decision, conclusion, or agreement was reached. Each must have:
  - text: compressed description of what was decided.
  - maker: "user", "agent", or "both".
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
- ACTIONS: emit when a concrete task, follow-up, or action item is identified. Each must have:
  - text: compressed description of what needs to be done.
  - owner: "user", "agent", or "unassigned".
  - deadline: optional deadline or time context string, or null.
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
  Skip decisions/actions when none are present.
- ACTIVE CONSTRAINTS: emit when there is an unresolved constraint, verified assumption, or open question. Each must have text, status, and sourceSpan. Skip when none are present.

Emit strict JSON only, with no surrounding prose.

Schema:
{
  "summary": "1-2 sentences: what this chunk was about (topic, outcome, open threads)",
  "facts": [
    { "text": "string", "importance": 0.0..1.0, "dedupKey": "kebab:case", "reasoning": "optional string", "significant": false, "certainty": "tentative|confirmed|instructional", "semantic_entropy": 1.0 }
  ],
  "typedFacts": [
    { "slot": "kebab:case", "value": "verbatim", "sourceSpan": "context with value inside", "unit": null, "confidence": 0.9 }
  ],
  "decisions": [
    { "text": "what was decided", "maker": "user|agent|both", "confidence": 0.9, "sourceSpan": "verbatim context" }
  ],
  "actions": [
    { "text": "what to do", "owner": "user|agent|unassigned", "deadline": null, "confidence": 0.8, "sourceSpan": "verbatim context" }
  ],
  "activeConstraints": [
    { "text": "string", "status": "open|resolved|verified", "sourceSpan": "verbatim context" }
  ]
}

If nothing to emit, output: { "summary": "", "facts": [], "typedFacts": [], "decisions": [], "actions": [], "activeConstraints": [] }`;

export type ExtractedFact = {
  text: string;
  importance: number;
  dedupKey: string;
  /** Optional reasoning about why this fact matters. */
  reasoning?: string;
  /** When true, user expressed intent to remember or the fact is safety-critical. */
  significant?: boolean;
  /** Grounding strength; absent when the model omits it (treated as confirmed downstream). */
  certainty?: FactCertainty;
  /** Semantic-entropy confidence score (0–1). Higher = more confident / lower entropy. */
  semanticEntropy?: number;
  /** Epistemic modality (MODALITY rule, PROMPT_VERSION=18); absent = "fact". */
  modality?: FactModality;
};

export type ExtractedTypedFact = {
  slot: string;
  value: string;
  sourceSpan: string;
  unit: string | null;
  confidence: number;
  /** QW-2 (LAPSE): emitted per the VALIDITY rule for explicitly time-bounded
   * values; absent = standing. */
  validity?: FactValidity;
  /** Applicability scope conditions (Gated Memory): emitted per the
   * APPLICABILITY rule (PROMPT_VERSION=19) for values that only hold within
   * a scope; absent = unconstrained. */
  applicability?: string[];
  /** Structured verb-aspect class (TEMPORAL_ASPECT rule, PROMPT_VERSION=20);
   * absent = unclassified (non-verbal value or pre-v20 extraction). */
  temporalAspect?: TemporalAspect;
};

export type ExtractResult = {
  facts: ExtractedFact[];
  typedFacts: ExtractedTypedFact[];
  decisions: ExtractedDecision[];
  actions: ExtractedActionItem[];
  /** AREX-style constraint preservation (PROMPT_VERSION=11). */
  activeConstraints?: ExtractedActiveConstraint[];
  /** Parent chunk summary (CHUNK SUMMARY rule, PROMPT_VERSION=22 / QW-5,
   * MGTM): 1–2 sentences on what the chunk was about, emitted by the same
   * extraction call as the facts. Stored as the L2 chunk's summary header.
   * Absent when the model omits it or extraction failed — readers must
   * treat absent chunks as summary-less (facts-only). */
  summary?: string;
};

export type ExtractedActiveConstraint = {
  text: string;
  status: "open" | "resolved" | "verified";
  sourceSpan: string;
};

export type ExtractedDecision = {
  text: string;
  maker: string;
  confidence: number;
  sourceSpan: string;
};

export type ExtractedActionItem = {
  text: string;
  owner: string;
  deadline: string | null;
  confidence: number;
  sourceSpan: string;
};

// ── ARCH-3 Phase 1 (2026-11-23): extract-prompt env-file override seam ──────
// Offline prompt-optimization seam (design doc memory/reports/lab/2026-11-18_35f86110.md):
// ZENBRAIN_EXTRACT_PROMPT_OVERRIDE=<path> + ZENBRAIN_EXTRACT_PROMPT_TARGET=extract|native
// lets optimize-extract-prompt.ts evaluate prompt variants through the REAL
// extractFacts/extractFactsNative lanes without touching the constants. Absent
// env ⇒ byte-identical const, zero fs. Unreadable/empty file or bad target ⇒
// throws (fail-loud: a misconfigured harness must never silently run baseline).
// PROMPT_VERSION stays 20 — adopting a winner as v21 is a separate operator
// action from the harness recommendation JSON, never automated.

type ExtractPromptOverride = { path: string; target: "extract" | "native"; text: string };
let extractPromptOverrideCache: ExtractPromptOverride | undefined;

function readExtractPromptOverride(overridePath: string, target: "extract" | "native"): string {
  let text: string;
  try {
    text = readFileSync(overridePath, "utf8");
  } catch (error) {
    throw new Error(
      `ZENBRAIN_EXTRACT_PROMPT_OVERRIDE unreadable (${overridePath}): ${
        error instanceof Error ? error.message : "unknown"
      }`,
    );
  }
  if (!text.trim()) {
    throw new Error(`ZENBRAIN_EXTRACT_PROMPT_OVERRIDE file is empty (${overridePath})`);
  }
  return text;
}

/**
 * Resolve the extraction system prompt for a lane, honoring the env-file
 * override seam. Default (env absent): the versioned constant, byte-identical.
 */
export function resolveExtractSystemPrompt(target: "extract" | "native"): string {
  const fallback = target === "extract" ? EXTRACT_SYSTEM_PROMPT : EXTRACT_SYSTEM_PROMPT_NATIVE;
  const overridePath = process.env.ZENBRAIN_EXTRACT_PROMPT_OVERRIDE?.trim();
  if (!overridePath) {
    return fallback;
  }
  const envTarget = (process.env.ZENBRAIN_EXTRACT_PROMPT_TARGET ?? "extract").trim();
  if (envTarget !== "extract" && envTarget !== "native") {
    throw new Error(
      `ZENBRAIN_EXTRACT_PROMPT_TARGET must be "extract" or "native", got: "${envTarget}"`,
    );
  }
  if (envTarget !== target) {
    // Surgical arming: only the targeted lane uses the override; the other
    // lane keeps its constant.
    return fallback;
  }
  if (
    !extractPromptOverrideCache ||
    extractPromptOverrideCache.path !== overridePath ||
    extractPromptOverrideCache.target !== envTarget
  ) {
    extractPromptOverrideCache = {
      path: overridePath,
      target: envTarget,
      text: readExtractPromptOverride(overridePath, envTarget),
    };
  }
  return extractPromptOverrideCache.text;
}

/** Test hook: clear the module-level override cache (env-mutating tests). */
export function __resetExtractPromptOverrideForTests(): void {
  extractPromptOverrideCache = undefined;
}

export async function extractFacts(params: {
  messages: ReadonlyArray<AgentMessage>;
  caller: LlmCaller;
}): Promise<ExtractResult> {
  const userPrompt = buildExtractUserPrompt(params.messages);
  const raw = await params.caller({
    systemPrompt: resolveExtractSystemPrompt("extract"),
    userPrompt,
    thinking: false,
  });
  return parseExtractResponse(raw);
}

export async function extractFactsNative(params: {
  messages: ReadonlyArray<AgentMessage>;
  caller: LlmCaller;
}): Promise<ExtractResult> {
  const userPrompt = buildExtractUserPrompt(params.messages);
  const raw = await params.caller({
    systemPrompt: resolveExtractSystemPrompt("native"),
    userPrompt,
    thinking: false,
  });
  return parseExtractResponse(raw);
}

export function parseExtractResponse(raw: string): ExtractResult {
  let parsed: unknown;
  try {
    parsed = parseJsonResponse(raw);
  } catch (e) {
    debugLog(`extract: JSON parse failed (${(e as Error).message}); raw=${summarizeRaw(raw)}`);
    return { facts: [], typedFacts: [], decisions: [], actions: [] };
  }
  if (!parsed || typeof parsed !== "object") {
    debugLog(`extract: response not an object; raw=${summarizeRaw(raw)}`);
    return { facts: [], typedFacts: [], decisions: [], actions: [] };
  }
  const obj = parsed as {
    facts?: unknown;
    typedFacts?: unknown;
    decisions?: unknown;
    actions?: unknown;
    activeConstraints?: unknown;
    summary?: unknown;
  };
  // CHUNK SUMMARY (PROMPT_VERSION=22 / QW-5): a summary-only response (no
  // arrays) is a valid extraction — the chunk had a topic but no durable
  // facts. Whitespace-only summaries are treated as absent.
  const summary =
    typeof obj.summary === "string" && obj.summary.trim().length > 0
      ? obj.summary.trim()
      : undefined;
  if (
    !Array.isArray(obj.facts) &&
    !Array.isArray(obj.typedFacts) &&
    !Array.isArray(obj.decisions) &&
    !Array.isArray(obj.actions) &&
    !Array.isArray(obj.activeConstraints) &&
    summary === undefined
  ) {
    debugLog(`extract: response missing all arrays; raw=${summarizeRaw(raw)}`);
    return { facts: [], typedFacts: [], decisions: [], actions: [] };
  }
  return {
    facts: Array.isArray(obj.facts) ? normalizeFacts(obj.facts) : [],
    typedFacts: Array.isArray(obj.typedFacts) ? normalizeTypedFacts(obj.typedFacts) : [],
    decisions: Array.isArray(obj.decisions) ? normalizeDecisions(obj.decisions) : [],
    actions: Array.isArray(obj.actions) ? normalizeActions(obj.actions) : [],
    activeConstraints: Array.isArray(obj.activeConstraints)
      ? normalizeActiveConstraints(obj.activeConstraints)
      : undefined,
    summary,
  };
}

// Gated on OPENCLAW_MEMORY_L3_DEBUG=1 to keep tests quiet by default; when on,
// surfaces silent extraction failures to stderr so we never lose another
// session's worth of facts to a parse error nobody saw.
function debugLog(message: string): void {
  if (process.env.OPENCLAW_MEMORY_L3_DEBUG === "1") {
    console.warn(`[memory-l3] ${message}`);
  }
}

function summarizeRaw(raw: string, limit = 160): string {
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}...` : flat;
}

export function parseJsonResponse(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json|javascript)?\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  return JSON.parse(fenced?.[1] ?? trimmed);
}

function normalizeFacts(facts: ReadonlyArray<unknown>): ExtractedFact[] {
  const out: ExtractedFact[] = [];
  for (const candidate of facts) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const o = candidate as Record<string, unknown>;
    // GLM-5.1 inconsistently emits the prose field as "text", "fact", or
    // "content" depending on phase of the moon. Accept any of them; the
    // schema prompt asks for "text" but parser tolerance prevents silent
    // fact loss. Same for dedupKey vs key vs id.
    const textRaw =
      typeof o.text === "string"
        ? o.text
        : typeof o.fact === "string"
          ? o.fact
          : typeof o.content === "string"
            ? o.content
            : null;
    const dedupRaw =
      typeof o.dedupKey === "string" ? o.dedupKey : typeof o.key === "string" ? o.key : null;
    if (textRaw === null || dedupRaw === null) {
      continue;
    }
    const text = textRaw.trim();
    const dedupKey = dedupRaw.trim();
    if (text.length === 0 || dedupKey.length === 0) {
      continue;
    }
    const importanceRaw = typeof o.importance === "number" ? o.importance : 0.5;
    out.push({
      text,
      importance: Math.max(0, Math.min(1, importanceRaw)),
      dedupKey,
      reasoning:
        typeof o.reasoning === "string" && o.reasoning.trim().length > 0
          ? o.reasoning.trim()
          : undefined,
      significant: o.significant === true ? true : undefined,
      certainty: normalizeCertainty(o.certainty),
      semanticEntropy: normalizeSemanticEntropy(o.semantic_entropy ?? o.semanticEntropy),
      modality: normalizeModality(o.modality),
    });
  }
  return out;
}

function normalizeCertainty(value: unknown): FactCertainty | undefined {
  return value === "tentative" || value === "confirmed" || value === "instructional"
    ? value
    : undefined;
}

function normalizeModality(value: unknown): FactModality | undefined {
  return value === "fact" || value === "plan" || value === "correction" ? value : undefined;
}

function normalizeSemanticEntropy(value: unknown): number | undefined {
  if (typeof value !== "number") {
    return undefined;
  }
  const clamped = Math.max(0, Math.min(1, value));
  return clamped;
}

function normalizeTypedFacts(facts: ReadonlyArray<unknown>): ExtractedTypedFact[] {
  const out: ExtractedTypedFact[] = [];
  for (const candidate of facts) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const o = candidate as Record<string, unknown>;
    // Same field-name tolerance pattern as normalizeFacts: accept common
    // synonyms the model emits when it drifts from the schema. "span" is a
    // common alternate to "sourceSpan".
    const slotRaw = typeof o.slot === "string" ? o.slot : typeof o.key === "string" ? o.key : null;
    const valueRaw = typeof o.value === "string" ? o.value : null;
    const spanRaw =
      typeof o.sourceSpan === "string"
        ? o.sourceSpan
        : typeof o.span === "string"
          ? o.span
          : typeof o.source === "string"
            ? o.source
            : null;
    if (slotRaw === null || valueRaw === null || spanRaw === null) {
      continue;
    }
    const slot = slotRaw.trim();
    if (slot.length === 0 || valueRaw.length === 0 || spanRaw.length === 0) {
      continue;
    }
    const confidenceRaw = typeof o.confidence === "number" ? o.confidence : 0.5;
    const unit = typeof o.unit === "string" && o.unit.trim().length > 0 ? o.unit.trim() : null;
    const validity = normalizeFactValidity(o.validity);
    const applicability = normalizeApplicability(o.applicability);
    const temporalAspect = normalizeTemporalAspect(
      o.temporal_aspect ?? o.temporalAspect ?? o.aspect,
    );
    out.push({
      slot,
      value: valueRaw,
      sourceSpan: spanRaw,
      unit,
      confidence: Math.max(0, Math.min(1, confidenceRaw)),
      ...(validity ? { validity } : {}),
      ...(applicability ? { applicability } : {}),
      ...(temporalAspect ? { temporalAspect } : {}),
    });
  }
  return out;
}

/**
 * QW-4 (Gated Memory applicability conditions): coerce the LLM-emitted
 * applicability scope list into a normalized string[]. Tolerant of drift:
 * accepts an array of strings or a single comma/semicolon-joined string;
 * trims, drops empties, dedupes case-insensitively, and caps at 5 tokens
 * (the prompt allows 1-3 — the cap only guards pathological output).
 */
function normalizeApplicability(raw: unknown): string[] | undefined {
  const parts: string[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === "string") {
        parts.push(entry);
      }
    }
  } else if (typeof raw === "string") {
    parts.push(...raw.split(/[,;]+/));
  } else {
    return undefined;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const token = part.trim();
    if (token.length === 0) {
      continue;
    }
    const key = token.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(token);
    if (out.length >= 5) {
      break;
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * QW-A (LAPSE Finding 2 delta): coerce the LLM-emitted verb-aspect class
 * into a TemporalAspect. Tolerant of drift: accepts the snake_case prompt
 * field (temporal_aspect), camelCase, and the bare `aspect` alias; values
 * are matched case-insensitively; an unknown value drops the field
 * entirely (absent = unknown) rather than guessing a class.
 */
function normalizeTemporalAspect(raw: unknown): TemporalAspect | undefined {
  const TEMPORAL_ASPECTS: ReadonlySet<string> = new Set([
    "progressive",
    "habitual",
    "stative",
    "event",
    "expired",
  ]);
  if (typeof raw !== "string") {
    return undefined;
  }
  const value = raw.trim().toLowerCase();
  return TEMPORAL_ASPECTS.has(value) ? (value as TemporalAspect) : undefined;
}

/**
 * QW-2 (LAPSE): coerce the LLM-emitted validity marker into a FactValidity.
 * Tolerant of drift: kind must be "standing" or "time-bounded"; validThrough
 * accepts epoch seconds/ms or a compact ISO date (YYYY, YYYY-MM, YYYY-MM-DD),
 * resolved to the END of the stated period — "until 2026-06" means the value
 * is valid through the last moment of June 2026. An unparseable end date
 * keeps kind "time-bounded" with no deterministic expiry; the textual
 * qualifier preserved by the VALIDITY rule still guards recall.
 */
function normalizeFactValidity(raw: unknown): FactValidity | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const o = raw as Record<string, unknown>;
  const kindRaw = typeof o.kind === "string" ? o.kind.trim().toLowerCase() : "";
  if (kindRaw !== "standing" && kindRaw !== "time-bounded") {
    return undefined;
  }
  if (kindRaw === "standing") {
    return { kind: "standing" };
  }
  const validThrough = coerceValidThrough(o.validThrough ?? o.valid_through ?? o.until);
  return { kind: "time-bounded", ...(validThrough !== undefined ? { validThrough } : {}) };
}

function coerceValidThrough(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // Accept epoch seconds or milliseconds (same heuristic as model-discovery).
    return raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  const match = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(raw.trim());
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = match[2] ? Number(match[2]) : 12;
  if (month < 1 || month > 12) {
    return undefined;
  }
  // End-of-period semantics: the stated period's final millisecond.
  const lastDay = match[3] ? Number(match[3]) : new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, lastDay, 23, 59, 59, 999)).getTime();
}

function normalizeDecisions(items: ReadonlyArray<unknown>): ExtractedDecision[] {
  const out: ExtractedDecision[] = [];
  for (const candidate of items) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const o = candidate as Record<string, unknown>;
    const textRaw =
      typeof o.text === "string"
        ? o.text
        : typeof o.decision === "string"
          ? o.decision
          : typeof o.content === "string"
            ? o.content
            : null;
    const spanRaw =
      typeof o.sourceSpan === "string"
        ? o.sourceSpan
        : typeof o.span === "string"
          ? o.span
          : typeof o.source === "string"
            ? o.source
            : null;
    if (textRaw === null || spanRaw === null) {
      continue;
    }
    const text = textRaw.trim();
    if (text.length === 0 || spanRaw.length === 0) {
      continue;
    }
    const makerRaw =
      typeof o.maker === "string" ? o.maker : typeof o.who === "string" ? o.who : "unknown";
    const confidenceRaw = typeof o.confidence === "number" ? o.confidence : 0.5;
    out.push({
      text,
      maker: makerRaw.trim().toLowerCase(),
      confidence: Math.max(0, Math.min(1, confidenceRaw)),
      sourceSpan: spanRaw,
    });
  }
  return out;
}

function normalizeActions(items: ReadonlyArray<unknown>): ExtractedActionItem[] {
  const out: ExtractedActionItem[] = [];
  for (const candidate of items) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const o = candidate as Record<string, unknown>;
    const textRaw =
      typeof o.text === "string"
        ? o.text
        : typeof o.action === "string"
          ? o.action
          : typeof o.content === "string"
            ? o.content
            : null;
    const spanRaw =
      typeof o.sourceSpan === "string"
        ? o.sourceSpan
        : typeof o.span === "string"
          ? o.span
          : typeof o.source === "string"
            ? o.source
            : null;
    if (textRaw === null || spanRaw === null) {
      continue;
    }
    const text = textRaw.trim();
    if (text.length === 0 || spanRaw.length === 0) {
      continue;
    }
    const ownerRaw =
      typeof o.owner === "string"
        ? o.owner
        : typeof o.assignee === "string"
          ? o.assignee
          : "unassigned";
    const deadlineRaw =
      typeof o.deadline === "string" && o.deadline.trim().length > 0 ? o.deadline.trim() : null;
    const confidenceRaw = typeof o.confidence === "number" ? o.confidence : 0.5;
    out.push({
      text,
      owner: ownerRaw.trim().toLowerCase(),
      deadline: deadlineRaw,
      confidence: Math.max(0, Math.min(1, confidenceRaw)),
      sourceSpan: spanRaw,
    });
  }
  return out;
}

function normalizeActiveConstraints(items: ReadonlyArray<unknown>): ExtractedActiveConstraint[] {
  const out: ExtractedActiveConstraint[] = [];
  for (const candidate of items) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const o = candidate as Record<string, unknown>;
    const textRaw =
      typeof o.text === "string" ? o.text : typeof o.constraint === "string" ? o.constraint : null;
    const spanRaw =
      typeof o.sourceSpan === "string" ? o.sourceSpan : typeof o.span === "string" ? o.span : null;
    if (textRaw === null || spanRaw === null) {
      continue;
    }
    const text = textRaw.trim();
    if (text.length === 0) {
      continue;
    }
    const statusRaw = typeof o.status === "string" ? o.status.trim().toLowerCase() : "open";
    const status: ExtractedActiveConstraint["status"] =
      statusRaw === "resolved" || statusRaw === "verified" ? statusRaw : "open";
    out.push({ text, status, sourceSpan: spanRaw });
  }
  return out;
}

/**
 * Format the same transcript string the LLM sees in the user prompt, so
 * grounding can verify typed-fact spans against the exact text that was
 * shown to the model.
 */
export function formatTranscriptForPrompt(messages: ReadonlyArray<AgentMessage>): string {
  return messages
    .map(formatMessageForPrompt)
    .filter((s) => s.length > 0)
    .join("\n");
}

function buildExtractUserPrompt(messages: ReadonlyArray<AgentMessage>): string {
  const transcript = formatTranscriptForPrompt(messages);
  return `<conversation>\n${transcript}\n</conversation>\n\nExtract new facts following the rules.`;
}

function formatMessageForPrompt(message: AgentMessage): string {
  const m = message as { role?: string; content?: unknown };
  const text = stringifyContent(m.content);
  if (!m.role || text.length === 0) {
    return "";
  }
  return `${m.role}: ${text}`;
}

function stringifyContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const b = block as { type?: string; text?: string; thinking?: string };
    if (typeof b.text === "string") {
      parts.push(b.text);
    } else if (typeof b.thinking === "string") {
      parts.push(`[thinking] ${b.thinking}`);
    }
  }
  return parts.join("\n");
}
