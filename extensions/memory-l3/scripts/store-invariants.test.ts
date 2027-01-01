import { describe, expect, it } from "vitest";
import {
  checkChunkReferences,
  checkEdges,
  checkExportFile,
  checkFacets,
  checkSharedIdentity,
  checkSharedLongterm,
  checkSupersession,
  checkTypedFacts,
  collectStoreInvariants,
  parseArgs,
  parseTypedBlob,
  renderReport,
} from "./store-invariants.mjs";

// QW-B (2027-01-01): pure unit tests over synthetic store shapes — healthy
// store passes clean; each invariant violation is flagged with its check id;
// legacy edge formats degrade to warnings, never failures.

const FACTS = [
  {
    id: "ltt-a1",
    slot: "9kw:base-url",
    value: "https://9kw.eu",
    archived: false,
    sourceChunkIds: ["chunk-000001-aa"],
    provenance: { chunkId: "chunk-000001-aa" },
    history: [],
    supersededBy: null,
  },
  {
    id: "ltt-a2",
    slot: "router:wan1",
    value: "Xfinity",
    archived: false,
    sourceChunkIds: ["chunk-000002-bb"],
    provenance: { chunkId: "chunk-000002-bb" },
    history: [{ value: "Quantum", supersededAt: 1 }],
    supersededBy: "Xfinity",
  },
];

describe("parseArgs", () => {
  it("parses --key=value and bare flags", () => {
    expect(parseArgs(["--root=/tmp/l3", "--json", "--strict"])).toEqual({
      root: "/tmp/l3",
      json: true,
      strict: true,
    });
  });
});

describe("parseTypedBlob", () => {
  it("parses a valid blob and reports no problems", () => {
    const { facts, problems } = parseTypedBlob(JSON.stringify({ facts: FACTS }));
    expect(facts).toHaveLength(2);
    expect(problems).toEqual([]);
  });

  it("flags non-JSON blobs and missing facts arrays", () => {
    expect(parseTypedBlob("not json").problems[0]).toContain("not JSON");
    expect(parseTypedBlob("{}").problems[0]).toContain("no facts[] array");
    expect(
      parseTypedBlob(
        JSON.stringify({ facts: [{ id: "x", slot: "s", value: "v" }, { slot: "s2" }] }),
      ).problems[0],
    ).toContain("has no string id");
  });
});

describe("checkTypedFacts", () => {
  it("passes on unique ids and unique active slots", () => {
    const findings = checkTypedFacts(FACTS);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("ok");
  });

  it("fails on duplicate fact ids", () => {
    const findings = checkTypedFacts([
      { id: "ltt-x", slot: "a", value: "1", archived: false },
      { id: "ltt-x", slot: "b", value: "2", archived: false },
    ]);
    expect(
      findings.some((f) => f.severity === "fail" && f.message.includes("duplicate fact id")),
    ).toBe(true);
  });

  it("fails on duplicate ACTIVE slots but tolerates archived duplicates", () => {
    const findings = checkTypedFacts([
      { id: "ltt-1", slot: "same", value: "1", archived: false },
      { id: "ltt-2", slot: "same", value: "2", archived: false },
      { id: "ltt-3", slot: "same", value: "0", archived: true },
    ]);
    expect(
      findings.some(
        (f) => f.severity === "fail" && f.message.includes("more than one ACTIVE fact"),
      ),
    ).toBe(true);
  });
});

describe("checkChunkReferences", () => {
  it("passes when every chunk id resolves", () => {
    const findings = checkChunkReferences(FACTS, ["chunk-000001-aa", "chunk-000002-bb"]);
    expect(findings[0]?.severity).toBe("ok");
  });

  it("fails on unresolved sourceChunkIds and provenance chunk ids", () => {
    const findings = checkChunkReferences(FACTS, ["chunk-000001-aa"]);
    expect(
      findings.some(
        (f) =>
          f.severity === "fail" &&
          f.message.includes("chunk-000002-bb") &&
          f.message.includes("resolve in neither"),
      ),
    ).toBe(true);
  });
});

describe("checkSupersession", () => {
  it("resolves supersededBy against other facts' values", () => {
    const findings = checkSupersession(FACTS);
    expect(findings[0]?.severity).toBe("ok");
    expect(findings[0]?.message).toContain("1 supersededBy link");
  });

  it("resolves supersededBy against a history value", () => {
    const facts = [
      {
        id: "ltt-h",
        slot: "s",
        value: "new",
        history: [{ value: "old", supersededAt: 1 }],
        supersededBy: "old",
      },
    ];
    expect(checkSupersession(facts)[0]?.severity).toBe("ok");
  });

  it("fails when supersededBy resolves nowhere", () => {
    const findings = checkSupersession([
      { id: "ltt-d", slot: "s", value: "new", history: [], supersededBy: "ghost" },
    ]);
    expect(findings.some((f) => f.severity === "fail" && f.message.includes("ghost"))).toBe(true);
  });
});

describe("checkEdges", () => {
  it("passes when both endpoints resolve", () => {
    const rows = [JSON.stringify({ a: "9kw:base-url", b: "router:wan1", weight: 1 })];
    const findings = checkEdges(rows, ["9kw:base-url", "router:wan1"]);
    expect(findings[0]?.severity).toBe("ok");
  });

  it("warns (never fails) on legacy-unresolved endpoints", () => {
    const rows = [JSON.stringify({ a: "078fe421-legacy", b: "af76181-legacy", weight: 1 })];
    const findings = checkEdges(rows, ["9kw:base-url"]);
    expect(findings.some((f) => f.severity === "warn" && f.message.includes("legacy"))).toBe(true);
    expect(findings.some((f) => f.severity === "fail")).toBe(false);
  });

  it("fails on malformed edge rows", () => {
    const findings = checkEdges(["not json", JSON.stringify({ a: 1, b: 2 })], []);
    expect(findings.some((f) => f.severity === "fail" && f.message.includes("malformed"))).toBe(
      true,
    );
  });
});

describe("checkFacets", () => {
  it("passes when every facet fact_id exists in the blob", () => {
    expect(checkFacets(["ltt-a1", "ltt-a2"], ["ltt-a1", "ltt-a2"])[0]?.severity).toBe("ok");
  });

  it("fails on orphan facet rows", () => {
    const findings = checkFacets(["ltt-a1", "ltt-ghost"], ["ltt-a1"]);
    expect(findings.some((f) => f.severity === "fail" && f.message.includes("ltt-ghost"))).toBe(
      true,
    );
  });
});

describe("checkSharedIdentity", () => {
  it("warns when the shared embedding identity is unset", () => {
    const findings = checkSharedIdentity([]);
    expect(findings[0]?.severity).toBe("warn");
    expect(findings[0]?.message).toContain("adopt-on-missing");
  });

  it("reports the recorded identity", () => {
    const findings = checkSharedIdentity([["embedding_model", "openai|text-embedding-3-small"]]);
    expect(findings[0]?.severity).toBe("ok");
    expect(findings[0]?.message).toContain("openai|text-embedding-3-small");
  });
});

describe("checkExportFile", () => {
  it("warns when the export is missing or empty", () => {
    expect(checkExportFile("/tmp/x/longterm-typed.md", null)[0]?.severity).toBe("warn");
    expect(
      checkExportFile("/tmp/x/longterm-typed.md", { exists: true, size: 0 })[0]?.severity,
    ).toBe("warn");
  });

  it("passes when the export exists non-empty", () => {
    expect(
      checkExportFile("/tmp/x/longterm-typed.md", { exists: true, size: 42 })[0]?.severity,
    ).toBe("ok");
  });
});

describe("checkSharedLongterm", () => {
  it("passes on well-formed rows with per-agent counts", () => {
    const rows = [
      {
        factId: "ltt-a1",
        sourceAgentId: "main",
        dedupKey: "k1",
        payload: JSON.stringify({ id: "ltt-a1" }),
      },
      {
        factId: "lt-a2",
        sourceAgentId: "main",
        dedupKey: "k2",
        payload: JSON.stringify({ id: "lt-a2" }),
      },
    ];
    const findings = checkSharedLongterm(rows);
    expect(findings[0]?.severity).toBe("ok");
    expect(findings[0]?.message).toContain("main=2");
  });

  it("fails on malformed payloads and missing identity fields", () => {
    const rows = [
      { factId: "f1", sourceAgentId: "main", dedupKey: "k1", payload: "not json" },
      { factId: null, sourceAgentId: null, dedupKey: null, payload: "{}" },
    ];
    const findings = checkSharedLongterm(rows);
    expect(findings.some((f) => f.severity === "fail" && f.message.includes("fail to parse"))).toBe(
      true,
    );
    expect(
      findings.some((f) => f.severity === "fail" && f.message.includes("missing fact_id")),
    ).toBe(true);
  });
});

describe("collectStoreInvariants", () => {
  it("returns an all-ok summary for a healthy store", () => {
    const report = collectStoreInvariants({
      typedRaw: JSON.stringify({ facts: FACTS }),
      proseRaw: JSON.stringify({ facts: [{ id: "lt-p1", dedupKey: "topic:x" }] }),
      knownChunkIds: ["chunk-000001-aa", "chunk-000002-bb"],
      edgeRows: [JSON.stringify({ a: "9kw:base-url", b: "router:wan1", weight: 1 })],
      facetFactIds: ["ltt-a1"],
      exportPath: "/root/longterm-typed.md",
      exportStats: { exists: true, size: 5000 },
      sharedKvRows: [["embedding_model", "openai|text-embedding-3-small"]],
      sharedLongtermRows: [
        {
          factId: "ltt-a1",
          sourceAgentId: "main",
          dedupKey: "k1",
          payload: JSON.stringify({ id: "ltt-a1" }),
        },
      ],
    });
    expect(report.summary).toEqual({ ok: 9, warn: 0, fail: 0 });
    expect(renderReport(report, "/db/l3.sqlite", "/shared.sqlite")).toContain(
      "summary: 9 ok / 0 warn / 0 fail",
    );
  });

  it("skips fact-level checks when the typed blob is unparseable", () => {
    const report = collectStoreInvariants({ typedRaw: "not json" });
    expect(report.summary.fail).toBe(1);
    expect(report.findings[0]?.check).toBe("typed-blob");
  });

  it("aggregates failures across checks", () => {
    // A parseable blob with broken contents so the fact-level checks run:
    // unresolved chunk refs, a dangling supersededBy, an orphan facet row,
    // plus a malformed shared-mirror payload.
    const report = collectStoreInvariants({
      typedRaw: JSON.stringify({
        facts: [
          {
            id: "ltt-broken",
            slot: "ghost:slot",
            value: "v",
            archived: false,
            sourceChunkIds: ["chunk-missing"],
            provenance: { chunkId: "chunk-missing" },
            history: [],
            supersededBy: "nowhere",
          },
        ],
      }),
      knownChunkIds: [],
      edgeRows: [],
      facetFactIds: ["ltt-ghost"],
      exportStats: null,
      sharedKvRows: [],
      sharedLongtermRows: [
        { factId: "f1", sourceAgentId: "main", dedupKey: "k1", payload: "not json" },
      ],
    });
    expect(report.summary.fail).toBeGreaterThanOrEqual(4); // chunk-refs, supersession, facets, shared-mirror
    expect(report.summary.warn).toBeGreaterThanOrEqual(2); // shared-identity, export
  });
});
