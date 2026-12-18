/**
 * Doom loop guard configuration
 */
export type DoomLoopGuardConfig = {
  /** Maximum consecutive failures before aborting (default: 5) */
  maxConsecutiveFailures?: number;
  /** Time window for failure counting in milliseconds (default: 300000 / 5 minutes) */
  failureWindowMs?: number;
  /** Failure types to count toward doom loop (default: all types) */
  countableFailures?: Array<"llm_error" | "tool_error" | "network_error" | "timeout">;
  /**
   * Semantic convergence detection config. When enabled, the guard tracks
   * assistant response embeddings and fires recovery when outputs become
   * nearly identical across consecutive turns (semantic stuck loop).
   */
  semanticConvergence?: {
    /** Number of response embeddings to keep in the rolling buffer (default: 5). */
    bufferSize?: number;
    /** Cosine similarity threshold above which responses are considered convergent (default: 0.92). */
    similarityThreshold?: number;
    /** Number of consecutive turns above threshold before recovery fires (default: 3). */
    consecutiveRounds?: number;
  };
  /**
   * Instruction-drift detection config. When enabled, the guard periodically
   * compares the agent's current activity embedding against the original user
   * prompt embedding. If similarity drops below a threshold for N consecutive
   * checks, drift recovery fires — catching cases where the agent is busily
   * doing the *wrong thing* (not stuck, not failing, just off-track).
   */
  driftDetection?: {
    /** Whether drift detection is active (default: true when block is present). */
    enabled?: boolean;
    /** Check every N turns (default: 5). */
    checkIntervalTurns?: number;
    /** Cosine similarity below which the activity is considered off-track (default: 0.3). */
    similarityThreshold?: number;
    /** Number of consecutive below-threshold checks before recovery fires (default: 2). */
    consecutiveRounds?: number;
  };
};
