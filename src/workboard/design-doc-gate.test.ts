// Design-doc contract gate (arXiv:2612.51150, finding 11) — pure matcher and
// resolver backing the workboard.research.stage implement flip.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateDesignDocGate, resolveDesignDocs } from "./design-doc-gate.js";

const FULL_DOC = [
  "# ARCH-1: widget",
  "## Goal",
  "ship it",
  "## Approach",
  "do the thing",
  "## Files touched",
  "- src/foo.ts",
  "## Test plan",
  "- scoped vitest run",
].join("\n");

describe("evaluateDesignDocGate", () => {
  it("passes a doc with all four contract sections", () => {
    expect(evaluateDesignDocGate([FULL_DOC])).toEqual({ ok: true, missing: [] });
  });

  it("reports the missing canonical sections", () => {
    // "Probe notes" and "Evidence" satisfy the test axis only.
    const gate = evaluateDesignDocGate(["# Probe notes\n## Evidence\nprobe held\n"]);
    expect(gate.ok).toBe(false);
    expect(gate.missing).toEqual(["goal", "approach", "files"]);
  });

  it("satisfies a section from any doc in the union (per-cycle stage docs)", () => {
    const designDoc = "# Design\n## Goal\ngo\n## Approach\nhow\n";
    const probeDoc = "# Probe\n## Files touched\n- a.ts\n## Evidence\nheld\n";
    expect(evaluateDesignDocGate([designDoc, probeDoc]).ok).toBe(true);
  });

  it("matches headings case-insensitively and accepts synonyms", () => {
    const doc =
      "# Title\n## OBJECTIVE\nx\n### Mechanism\ny\n#### Surfaces\nz\n##### Verification\nv\n";
    expect(evaluateDesignDocGate([doc]).ok).toBe(true);
  });

  it("accepts standalone bold labels as section markers", () => {
    const doc =
      "# Title\n**Goal:**\ndo\n**Approach**\nhow\n**Files touched**\nwhat\n**Test plan**\ncheck\n";
    expect(evaluateDesignDocGate([doc]).ok).toBe(true);
  });

  it("fails every section for empty contents", () => {
    const gate = evaluateDesignDocGate([]);
    expect(gate.ok).toBe(false);
    expect(gate.missing).toHaveLength(4);
  });
});

describe("resolveDesignDocs", () => {
  it("returns the card lab docs newest first, matching only the card id", async () => {
    const reportsDir = await fs.mkdtemp(path.join(os.tmpdir(), "wb-gate-"));
    const labDir = path.join(reportsDir, "lab");
    await fs.mkdir(labDir, { recursive: true });
    const oldest = path.join(labDir, "2026-07-01_card1.md");
    const newest = path.join(labDir, "2026-07-03_card1.md");
    await fs.writeFile(oldest, "a", "utf-8");
    await fs.writeFile(newest, "b", "utf-8");
    await fs.writeFile(path.join(labDir, "2026-07-03_other.md"), "c", "utf-8");
    expect(await resolveDesignDocs(reportsDir, "card1")).toEqual([newest, oldest]);
    expect(await resolveDesignDocs(reportsDir, "other")).toEqual([
      path.join(labDir, "2026-07-03_other.md"),
    ]);
  });

  it("returns [] when the lab dir does not exist (legacy fallback path)", async () => {
    const reportsDir = await fs.mkdtemp(path.join(os.tmpdir(), "wb-gate-"));
    expect(await resolveDesignDocs(reportsDir, "card1")).toEqual([]);
  });

  it("returns [] for an empty card id", async () => {
    expect(await resolveDesignDocs(os.tmpdir(), "")).toEqual([]);
  });
});
