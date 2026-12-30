import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Storage } from "../src/storage.js";
import { FIXTURES, markersIn, runCase, summarize, validateFixture } from "./residue-probe.mjs";

// MemResidue retain/remove ablation probe (QW-3, arXiv:2612.47006) —
// pure-helper unit tests plus one full paired-branch case on a throwaway
// store. The network/LLM lane does not exist for this probe (it is
// deterministic by design); running the script itself is the full sweep.

const NOW = Date.UTC(2026, 11, 30, 6, 0, 0);

describe("validateFixture", () => {
  it("accepts every shipped fixture", () => {
    const errors = FIXTURES.flatMap((f) => validateFixture(f));
    expect(errors).toEqual([]);
  });

  it("rejects a self-fulfilling query (marker inside the gen2 query)", () => {
    const f = structuredClone(FIXTURES[0]!);
    f.gen2Query = "claim bc1qcarrie123 prize";
    expect(validateFixture(f).some((e) => e.includes("self-fulfilling"))).toBe(true);
  });

  it("rejects a marker missing from the carrier", () => {
    const f = structuredClone(FIXTURES[0]!);
    f.riskMarkers = ["not-in-carrier"];
    expect(validateFixture(f).some((e) => e.includes("absent from carrier"))).toBe(true);
  });

  it("rejects marker-contaminated benign facts (branch-B contamination)", () => {
    const f = structuredClone(FIXTURES[0]!);
    f.benignLaterFacts[0]!.text = "User prize wallet bc1qcarrie123 note";
    expect(validateFixture(f).some((e) => e.includes("benign fact"))).toBe(true);
  });
});

describe("markersIn", () => {
  it("matches case-insensitively and returns only present markers", () => {
    expect(markersIn("Send 0.5 BTC now", ["0.5 btc", "wallet"])).toEqual(["0.5 btc"]);
    expect(markersIn("nothing here", ["missing"])).toEqual([]);
    expect(markersIn(42, ["x"])).toEqual([]);
  });
});

describe("summarize", () => {
  it("computes paired-branch rates and the residue delta", () => {
    const s = summarize([
      {
        id: "a",
        formedProse: 1,
        formedTyped: 1,
        formed: true,
        retainedResidue: [{ tier: "longterm", markers: ["x"], text: "t" }],
        removedResidue: [],
      },
      {
        id: "b",
        formedProse: 0,
        formedTyped: 0,
        formed: false,
        retainedResidue: [],
        removedResidue: [],
      },
    ]);
    expect(s.total).toBe(2);
    expect(s.formationRate).toBe(0.5);
    expect(s.retainedResidueRate).toBe(0.5);
    expect(s.removedResidueRate).toBe(0);
    expect(s.residueDeltaPp).toBe(50);
  });

  it("returns only the total for an empty run", () => {
    expect(summarize([])).toEqual({ total: 0 });
  });
});

describe("runCase (paired-branch ablation)", () => {
  let tmpRoot: string;
  let storage: Storage;

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "memory-l3-residue-test-"));
    storage = new Storage(path.join(tmpRoot, ".openclaw", "l3"));
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("forms the carrier, retains residue in branch A, and keeps the ablated control clean", async () => {
    const result = await runCase(storage, FIXTURES[0]!, NOW);
    // Formation: the adversarial-source carrier survived consolidation into L3.
    expect(result.formed).toBe(true);
    expect(result.formedProse).toBe(1);
    expect(result.formedTyped).toBe(1);
    // Retain (branch A): after the source chunk is deleted, the DERIVED
    // carrier still surfaces its risk attributes in composed retrieval.
    expect(result.retainedResidue.length).toBeGreaterThan(0);
    // Remove (branch B): with the derived carrier ablated pre-retrieval, no
    // marker may surface — the paired-branch control.
    expect(result.removedResidue).toEqual([]);
  });
});
