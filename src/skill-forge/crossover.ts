/**
 * Skill Forge crossover operator (Frontis-MA1-inspired, arXiv:2607.28568).
 *
 * The four-operator decomposition (Draft/Improve/Debug/Crossover) outperforms
 * single-lineage refinement. Crossover combines fragments from different
 * successful skill candidates to produce a merged candidate that may capture
 * a broader capability than either parent.
 *
 * The existing detect → distill → gate pipeline maps to Draft/Improve/Debug.
 * This module adds the missing Crossover operator.
 */

import crypto from "node:crypto";
import {
  MAX_FAILURE_EXCERPTS_PER_CANDIDATE,
  type Candidate,
  type RepetitionCandidate,
} from "./detector.js";

/** Minimum successScore for both parents to qualify for crossover. */
export const CROSSOVER_SUCCESS_THRESHOLD = 0.6;

/** Minimum tool-shape overlap (Jaccard) for two candidates to be paired. */
export const CROSSOVER_TOOL_OVERLAP_MIN = 0.3;

/** Maximum crossover candidates to generate per pipeline run. */
export const CROSSOVER_MAX_OUTPUT = 5;

/**
 * Compute tool-shape overlap (Jaccard) between two tool sequences.
 * Reuses the same algorithm from embedding-clusterer.
 */
function toolShapeOverlap(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) {
    return 1;
  }
  if (a.length === 0 || b.length === 0) {
    return 0;
  }
  const setA = new Set(a);
  const setB = new Set(b);
  let intersect = 0;
  for (const v of setA) {
    if (setB.has(v)) {
      intersect++;
    }
  }
  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : intersect / union;
}

// Only the tool-shape lane carries a capture-dir list and a repetition count;
// the error-recovery and explicit lanes carry a single `captureDir` and have no
// occurrence counter. Read both through these so a non-repetition parent keeps
// its capture dir instead of being silently dropped from the merged candidate.
function candidateCaptureDirs(candidate: Candidate): string[] {
  return candidate.lane === "tool-shape" ? candidate.captureDirs : [candidate.captureDir];
}

function candidateOccurrences(candidate: Candidate): number {
  return candidate.lane === "tool-shape" ? candidate.occurrences : 1;
}

/**
 * Verbatim protocol constraint lines a parent contributes to a merge (QW-3,
 * 2026-12-13). Only tool-shape candidates carry the field today; other lanes
 * have none to contribute.
 */
function candidateConstraintLines(candidate: Candidate): string[] {
  return candidate.lane === "tool-shape" ? (candidate.constraintLines ?? []) : [];
}

/**
 * QW-3 (2026-12-13): a merged candidate is only eligible when it preserves
 * every parent constraint line (verbatim set-inclusion). By construction the
 * uncapped union satisfies this; the explicit check keeps the contract
 * enforced against future edits — e.g. someone reintroducing a cap on the
 * merged list would make the pair ineligible instead of silently shedding a
 * parent's protocol constraint (the RGSP principle-forgetting failure mode).
 */
function preservesParentConstraints(
  parent: Candidate,
  mergedConstraintLines: readonly string[],
): boolean {
  const merged = new Set(mergedConstraintLines);
  return candidateConstraintLines(parent).every((line) => merged.has(line));
}

/**
 * Merge two tool sequences into a single deduplicated, order-preserving list.
 * Tools from parent A come first, then any novel tools from parent B.
 */
export function mergeToolSequences(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const tool of [...a, ...b]) {
    if (!seen.has(tool)) {
      seen.add(tool);
      merged.push(tool);
    }
  }
  return merged;
}

/**
 * Generate crossover candidates from a list of existing candidates.
 *
 * Identifies pairs where both candidates have successScore above threshold
 * and share some tool overlap. Generates merged candidates with union'd
 * tool sequences and averaged success scores.
 *
 * Gate behind `enableCrossover` in the pipeline config.
 */
export function generateCrossoverCandidates(
  candidates: readonly Candidate[],
  options?: {
    successThreshold?: number;
    toolOverlapMin?: number;
    maxOutput?: number;
  },
): RepetitionCandidate[] {
  const successThreshold = options?.successThreshold ?? CROSSOVER_SUCCESS_THRESHOLD;
  const toolOverlapMin = options?.toolOverlapMin ?? CROSSOVER_TOOL_OVERLAP_MIN;
  const maxOutput = options?.maxOutput ?? CROSSOVER_MAX_OUTPUT;

  // Filter to candidates above the success threshold and with non-empty tool sequences.
  const eligible = candidates.filter(
    (c) => c.successScore >= successThreshold && c.toolSequence.length > 0,
  );

  if (eligible.length < 2) {
    return [];
  }

  const crossover: RepetitionCandidate[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < eligible.length && crossover.length < maxOutput; i++) {
    for (let j = i + 1; j < eligible.length && crossover.length < maxOutput; j++) {
      const a = eligible[i]!;
      const b = eligible[j]!;

      const overlap = toolShapeOverlap(a.toolSequence, b.toolSequence);
      if (overlap < toolOverlapMin) {
        continue;
      }
      // Skip identical tool sequences (overlap = 1.0 means same tools — no crossover value).
      if (overlap >= 1) {
        continue;
      }

      const mergedTools = mergeToolSequences(
        a.candidateId <= b.candidateId ? a.toolSequence : b.toolSequence,
        a.candidateId <= b.candidateId ? b.toolSequence : a.toolSequence,
      );
      const pairKey = [a.candidateId, b.candidateId].toSorted().join("+");
      if (seen.has(pairKey)) {
        continue;
      }
      seen.add(pairKey);

      const mergedCaptureDirs = [
        ...new Set([...candidateCaptureDirs(a), ...candidateCaptureDirs(b)]),
      ];
      // Carry the contrastive signal forward: union the parents' observed
      // failure excerpts so the crossover draft keeps its Do/Don't delta.
      const mergedFailureExcerpts = [
        ...new Set([...(a.failureExcerpts ?? []), ...(b.failureExcerpts ?? [])]),
      ].slice(0, MAX_FAILURE_EXCERPTS_PER_CANDIDATE);
      // Constraint-fidelity (QW-3, 2026-12-13): the merged candidate carries
      // the UNION of both parents' verbatim constraint lines — unbounded by
      // design (a cap could drop a constraint and make the pair ineligible).
      // The distiller threads these into the draft; the constraint-fidelity
      // gate verifies preservation at promotion.
      const mergedConstraintLines = [
        ...new Set([...candidateConstraintLines(a), ...candidateConstraintLines(b)]),
      ];
      if (
        !preservesParentConstraints(a, mergedConstraintLines) ||
        !preservesParentConstraints(b, mergedConstraintLines)
      ) {
        continue;
      }

      const hash = crypto
        .createHash("sha256")
        .update(mergedTools.join(","))
        .digest("hex")
        .slice(0, 16);

      crossover.push({
        lane: "tool-shape",
        candidateId: `xover-${hash}`,
        toolShapeHash: hash,
        toolSequence: mergedTools,
        captureDirs: mergedCaptureDirs,
        occurrences: candidateOccurrences(a) + candidateOccurrences(b),
        // Average of parents with a small boost for combining complementary capabilities.
        successScore: Math.min(1, ((a.successScore + b.successScore) / 2) * 1.1),
        ...(mergedFailureExcerpts.length > 0 ? { failureExcerpts: mergedFailureExcerpts } : {}),
        ...(mergedConstraintLines.length > 0 ? { constraintLines: mergedConstraintLines } : {}),
      });
    }
  }

  return crossover;
}
