#!/usr/bin/env node
// Deictic-merge audit (QW-3, 2026-12-17 — "My Mom" §2 speaker-attribution
// measurement slice, Cloudflare/My-Mom-class referent-collapse risk).
//
// Read-only diagnostic: quantifies speaker-referent ambiguity for RELATIONAL
// NOUNS — possessive + kinship/role phrases ("my brother", "your boss",
// "our neighbor"). The failure class: the same relational noun uttered by
// two different speakers refers to two different people, but extraction has
// no speaker-anchored *referent* field, so the two can collapse into one
// entity at the typed-fact level. The amplifier is the cross-agent shared
// store (longterm-shared.sqlite), where many actors write facts.
//
// The data model already carries partial speaker awareness — `participants`
// on typed facts, `eventTime`/`mentionTime`, the `actor` facet on
// l3_message_chunks — but nobody has measured whether those fields actually
// disambiguate relational-noun referents. This script closes that loop with
// a recorded number, the same way temporal-survival-audit.mjs quantified
// temporal-anchor loss: evidence first, then decide on an extraction-prompt
// referent field.
//
// Method:
//   PRE side  — l1_archive/<chunkId>.jsonl messages: extract relational-noun
//               mentions, attributed to the speaker (record role/actor). A
//               noun used by >= 2 distinct speakers is COLLISION-PRONE (the
//               merge-risk population).
//   POST side — typed facts: L2 chunk frontmatter typedFacts + L3
//               longterm_typed KV facts. For every fact mentioning a
//               collision noun, score whether it carries a referent anchor:
//               `participants` (speaker/date-aware retrieval) or a verbatim
//               provenance quote/sourceSpan that still contains the
//               possessive phrase (deixis preserved). Facts with neither are
//               AMBIGUOUS — indistinguishable from the other speaker's fact.
//
// Usage:
//   node extensions/memory-l3/scripts/deictic-merge-audit.mjs \
//     [--root=<l3 dir>] [--limit=N] [--verbose]
//
// Root resolution: --root → <cwd>/.openclaw/l3 → ~/.openclaw/workspace/.openclaw/l3.
// Never writes to the store; safe to run against a live gateway.

import { readFile, readdir } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// ── Pure helpers (exported for unit tests — no network, no I/O) ─────────────

// Kinship + social-role nouns. The relational-noun class the extraction
// prompt cannot anchor today: whose brother/boss/neighbor it is.
export const RELATIONAL_NOUNS = [
  // kinship
  "brother",
  "sister",
  "mother",
  "mom",
  "father",
  "dad",
  "wife",
  "husband",
  "son",
  "daughter",
  "child",
  "kid",
  "kids",
  "children",
  "baby",
  "cousin",
  "uncle",
  "aunt",
  "nephew",
  "niece",
  "grandfather",
  "grandmother",
  "grandma",
  "grandpa",
  "grandson",
  "granddaughter",
  "sibling",
  "siblings",
  "parent",
  "parents",
  "in-laws",
  "family",
  // social / professional relations
  "boss",
  "manager",
  "coworker",
  "colleague",
  "teammate",
  "partner",
  "roommate",
  "neighbor",
  "friend",
  "boyfriend",
  "girlfriend",
  "fiance",
  "fiancee",
  "spouse",
  "landlord",
  "tenant",
  "teacher",
  "professor",
  "student",
  "mentor",
  "client",
  "customer",
  "doctor",
  "dentist",
  "therapist",
  "accountant",
  "lawyer",
  "dog",
  "cat",
  "pet",
];

// Possessive determiners mark the deictic anchor — WHOSE relation it is.
const POSSESSIVES = "my|your|our|his|her|their|its";

// Linear-time pattern: literal alternation + simple whitespace — no nested
// quantifiers (ReDoS discipline shared with the other audit scripts).
const RELATIONAL_RE = new RegExp(
  `\\b(?:${POSSESSIVES})\\s+(${[...RELATIONAL_NOUNS].toSorted().join("|")})\\b`,
  "gi",
);

/** Extract relational-noun mentions from text.
 * @returns {Array<{noun: string, possessive: string, phrase: string}>} */
export function extractRelationalMentions(text) {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }
  const mentions = [];
  for (const m of text.matchAll(RELATIONAL_RE)) {
    mentions.push({
      possessive: m[0].split(/\s+/)[0].toLowerCase(),
      noun: m[1].toLowerCase(),
      phrase: m[0].toLowerCase(),
    });
  }
  return mentions;
}

/** Flatten an l1-archive message record to plain text (role + content
 * blocks) — same flattening as temporal-survival-audit.mjs. */
export function messageText(record) {
  const parts = [];
  if (typeof record?.role === "string") parts.push(record.role);
  const content = record?.content;
  if (typeof content === "string") {
    parts.push(content);
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block === "string") parts.push(block);
      else if (block && typeof block.text === "string") parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/** Speaker key for an l1-archive record: explicit actor field when present,
 * else the role. Falls back to "unknown" so unaudited records still count. */
export function recordSpeaker(record) {
  if (typeof record?.actor === "string" && record.actor.trim()) {
    return record.actor.trim().toLowerCase();
  }
  if (typeof record?.role === "string" && record.role.trim()) {
    return record.role.trim().toLowerCase();
  }
  return "unknown";
}

/** Concatenate the text-bearing fields of a typed fact (L2 TypedFact or L3
 * LongTermTypedFact) so mention checks see slot/value/quote spans. */
export function factMentionText(fact) {
  if (!fact || typeof fact !== "object") {
    return "";
  }
  const parts = [];
  for (const key of ["value", "subject", "slot", "kind", "text", "unit", "sourceSpan"]) {
    const v = fact[key];
    if (typeof v === "string") parts.push(v);
  }
  const quote = fact?.provenance?.quote;
  if (typeof quote === "string") parts.push(quote);
  return parts.join("\n");
}

/** Does the fact's text mention the noun as a whole word? */
export function factMentionsNoun(fact, noun) {
  const text = factMentionText(fact);
  if (!text) return false;
  const re = new RegExp(`\\b${noun}\\b`, "i");
  return re.test(text);
}

/** Referent anchors a typed fact can carry for a relational noun.
 *  - participants: typed-fact participants[] (speaker/date-aware retrieval)
 *  - quoteDeixis:  verbatim source quote still contains the possessive
 *                 phrase, so a reader can recover whose relation it is
 *  - session:      sourceSessionId enables session-scoped lookup (weakest) */
export function factAnchoring(fact, noun) {
  const participants = Array.isArray(fact?.participants) && fact.participants.length > 0;
  const sourceText = [fact?.sourceSpan, fact?.provenance?.quote]
    .filter((s) => typeof s === "string")
    .join("\n");
  const quoteDeixis =
    typeof sourceText === "string" &&
    sourceText.length > 0 &&
    new RegExp(`\\b(?:${POSSESSIVES})\\s+${noun}\\b`, "i").test(sourceText);
  const session = typeof fact?.sourceSessionId === "string" && fact.sourceSessionId.length > 0;
  return { participants, quoteDeixis, session };
}

/** A fact is DISAMBIGUATED for a collision noun when it carries a strong
 * referent anchor: participants, or preserved possessive deixis in the
 * verbatim quote. A session id alone enables lookup but does not itself
 * separate the two speakers' facts. */
export function isDisambiguated(fact, noun) {
  const a = factAnchoring(fact, noun);
  return a.participants || a.quoteDeixis;
}

/** Score the post side: for every collision noun, partition the facts that
 * mention it into disambiguated / ambiguous. Returns a per-noun summary. */
export function scoreCollisionFacts(collisionNouns, facts) {
  const perNoun = new Map();
  for (const noun of collisionNouns) {
    perNoun.set(noun, { noun, facts: 0, disambiguated: 0, ambiguous: 0, sessions: 0 });
  }
  for (const fact of facts) {
    for (const noun of collisionNouns) {
      if (!factMentionsNoun(fact, noun)) continue;
      const s = perNoun.get(noun);
      s.facts += 1;
      const anchor = factAnchoring(fact, noun);
      if (isDisambiguated(fact, noun)) {
        s.disambiguated += 1;
      } else {
        s.ambiguous += 1;
      }
      if (anchor.session) s.sessions += 1;
    }
  }
  return perNoun;
}

/** Aggregate a verdict from per-noun scoring. */
export function summarizeDeicticAudit(perNoun) {
  let factTotal = 0;
  let disambiguated = 0;
  let ambiguous = 0;
  for (const s of perNoun.values()) {
    factTotal += s.facts;
    disambiguated += s.disambiguated;
    ambiguous += s.ambiguous;
  }
  const rate = factTotal === 0 ? null : disambiguated / factTotal;
  return { factTotal, disambiguated, ambiguous, rate };
}

// ── CLI (guarded: importing the module must not open the store) ─────────────

const args = process.argv.slice(2);
const argVal = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split("=").slice(1).join("=") : null;
};
const VERBOSE = args.includes("--verbose");
const LIMIT = Number.parseInt(argVal("limit") ?? "0", 10);

async function resolveRoot() {
  const explicit = argVal("root");
  if (explicit) return explicit;
  const cwdCandidate = path.join(process.cwd(), ".openclaw", "l3");
  try {
    await readdir(cwdCandidate);
    return cwdCandidate;
  } catch {
    return path.join(os.homedir(), ".openclaw", "workspace", ".openclaw", "l3");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = await resolveRoot();
  const archiveDir = path.join(root, "l1_archive");
  const dbPath = path.join(root, "l3.sqlite");

  let archiveFiles;
  try {
    archiveFiles = (await readdir(archiveDir)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    console.error(`error: no l1_archive directory under ${root} — pass --root=<l3 dir>`);
    process.exit(1);
  }
  if (LIMIT > 0) archiveFiles = archiveFiles.slice(0, LIMIT);

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    console.error(`error: cannot open ${dbPath} read-only`);
    process.exit(1);
  }

  // PRE side: relational mentions per speaker, per chunk.
  // noun → Map<speaker, count>; also noun → set of chunks (for verbose).
  const nounSpeakers = new Map();
  const nounChunks = new Map();
  let totalMentions = 0;
  let chunksWithMentions = 0;
  let unpaired = 0;
  const verboseChunkRows = [];

  for (const file of archiveFiles) {
    const chunkId = file.replace(/\.jsonl$/, "");
    let raw;
    try {
      raw = await readFile(path.join(archiveDir, file), "utf8");
    } catch {
      unpaired += 1;
      continue;
    }
    let chunkMentions = 0;
    const chunkSpeakers = new Map();
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const text = messageText(record);
      const speaker = recordSpeaker(record);
      for (const m of extractRelationalMentions(text)) {
        totalMentions += 1;
        chunkMentions += 1;
        if (!nounSpeakers.has(m.noun)) nounSpeakers.set(m.noun, new Map());
        const speakers = nounSpeakers.get(m.noun);
        speakers.set(speaker, (speakers.get(speaker) ?? 0) + 1);
        if (!nounChunks.has(m.noun)) nounChunks.set(m.noun, new Set());
        nounChunks.get(m.noun).add(chunkId);
        chunkSpeakers.set(
          `${m.noun}(${speaker})`,
          (chunkSpeakers.get(`${m.noun}(${speaker})`) ?? 0) + 1,
        );
      }
    }
    if (chunkMentions > 0) {
      chunksWithMentions += 1;
      if (VERBOSE) {
        verboseChunkRows.push({ chunkId, mentions: chunkMentions, speakers: chunkSpeakers });
      }
    }
  }

  // POST side: typed facts. L2 chunk frontmatter typedFacts first…
  const facts = [];
  const l2Sources = new Map(); // fact index → chunkId
  const selectChunks = db.prepare("SELECT id, frontmatter FROM l3_l2_chunks");
  for (const row of selectChunks.all()) {
    try {
      const fm = JSON.parse(row.frontmatter);
      for (const typed of fm.typedFacts ?? []) {
        if (typed && typeof typed === "object") {
          facts.push(typed);
          l2Sources.set(facts.length - 1, row.id);
        }
      }
    } catch {
      // malformed frontmatter — pre-side table already reflects the chunk
    }
  }
  // …then the L3 long-term typed KV tier.
  let l3FactCount = 0;
  try {
    const kv = db.prepare("SELECT value FROM l3_kv WHERE key = 'longterm_typed'").get();
    if (kv) {
      const frontmatter = JSON.parse(kv.value);
      for (const fact of frontmatter.facts ?? []) {
        if (fact && typeof fact === "object") {
          facts.push(fact);
          l3FactCount += 1;
        }
      }
    }
  } catch {
    // no longterm_typed KV row / malformed JSON — L2 slice still reports
  }
  db.close();

  // Collision nouns: used by >= 2 distinct speakers pre-compaction.
  const collisionNouns = [];
  for (const [noun, speakers] of nounSpeakers) {
    if (speakers.size >= 2) {
      collisionNouns.push({
        noun,
        speakers: [...speakers.entries()],
        chunks: nounChunks.get(noun).size,
      });
    }
  }
  collisionNouns.sort(
    (a, b) => b.speakers.length - a.speakers.length || a.noun.localeCompare(b.noun),
  );

  const perNoun = scoreCollisionFacts(
    collisionNouns.map((c) => c.noun),
    facts,
  );
  const summary = summarizeDeicticAudit(perNoun);

  const pct = (n, d) => (d === 0 ? null : `${((100 * n) / d).toFixed(1)}%`);

  console.log(`deictic-merge-audit — root: ${root}`);
  console.log(
    `pre: ${totalMentions} relational-noun mentions across ${chunksWithMentions} chunks ` +
      `(unpaired: ${unpaired}); distinct nouns: ${nounSpeakers.size}; ` +
      `collision nouns (>= 2 speakers): ${collisionNouns.length}`,
  );
  console.log(`post: typed facts scanned: ${facts.length - l3FactCount} L2 + ${l3FactCount} L3`);
  console.log("");

  if (collisionNouns.length === 0) {
    console.log("VERDICT: no relational noun is shared by two speakers — no merge risk to measure");
    process.exit(0);
  }

  console.log("collision-noun table (pre speakers → post fact disambiguation):");
  console.log("noun           speakers  pre-chunks  facts  disambig  ambiguous  sessions");
  for (const c of collisionNouns) {
    const s = perNoun.get(c.noun);
    const speakerList = c.speakers.map(([sp, n]) => `${sp}:${n}`).join(",");
    console.log(
      `${c.noun.padEnd(14)} ${String(c.speakers.length).padStart(3)} (${speakerList})  ` +
        `${String(c.chunks).padStart(7)}  ${String(s.facts).padStart(5)}  ` +
        `${String(s.disambiguated).padStart(7)}  ${String(s.ambiguous).padStart(9)}  ${String(s.sessions).padStart(7)}`,
    );
  }
  console.log("");
  console.log(
    `OVERALL: ${summary.disambiguated}/${summary.factTotal} collision-noun facts carry a referent anchor = ` +
      `${pct(summary.disambiguated, summary.factTotal) ?? "n/a"}; ambiguous: ${summary.ambiguous}`,
  );

  if (summary.rate === null) {
    console.log(
      "VERDICT: collision nouns exist pre-compaction but no typed fact mentions them — extraction drops the relational noun entirely (a different, also-measurable loss)",
    );
  } else if (summary.rate >= 1) {
    console.log(
      "VERDICT: PASS — every collision-noun fact carries a referent anchor (participants or preserved deixis)",
    );
  } else {
    console.log(
      "VERDICT: BELOW 100% — " +
        `${summary.ambiguous} collision-noun fact(s) have neither participants nor preserved possessive deixis; ` +
        "two speakers' relational facts are indistinguishable there. The indicated fix is an " +
        "extraction-prompt speaker-anchored referent field (which speaker owns the relation), " +
        "threaded into participants at extraction time — evidence-gated, this number is the baseline.",
    );
  }

  if (VERBOSE) {
    if (verboseChunkRows.length > 0) {
      console.log("");
      console.log("per-chunk pre-side mentions (all, not only collisions):");
      for (const r of verboseChunkRows.slice(0, 20)) {
        const speakers = [...r.speakers.entries()].map(([k, n]) => `${k}:${n}`).join(", ");
        console.log(`  ${r.chunkId}  ${r.mentions} mention(s)  [${speakers}]`);
      }
      if (verboseChunkRows.length > 20) {
        console.log(`  … ${verboseChunkRows.length - 20} more chunks`);
      }
    }
  }
}
