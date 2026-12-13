import { describe, expect, it } from "vitest";
import { applyVerbatimGuard, extractVerbatimSpans } from "./verbatim-guard.js";

// F3 extractive-span guard (2026-08-28): unique verbatim-critical spans must
// survive tool-output compression; duplicated (bulk) spans may legitimately
// be dropped. Patterns are linear-time — these tests pin the shapes.

describe("extractVerbatimSpans", () => {
  it("collects unique paths, hex constants, and config keys", () => {
    const spans = extractVerbatimSpans(
      "edited /etc/unbound/unbound.conf then ioctl 0x40046d2b with frame_rate=60",
    );
    expect(spans).toContain("/etc/unbound/unbound.conf");
    expect(spans).toContain("0x40046d2b");
    expect(spans).toContain("frame_rate=60");
  });

  it("drops bulk-duplicated spans", () => {
    const spans = extractVerbatimSpans("/var/log/app.log line1 /var/log/app.log line2");
    expect(spans).not.toContain("/var/log/app.log");
  });

  it("returns empty for plain prose", () => {
    expect(extractVerbatimSpans("the build finished successfully today")).toEqual([]);
  });
});

describe("applyVerbatimGuard", () => {
  it("re-attaches dropped unique spans as a tail line", () => {
    const before = "configured /etc/unbound/unbound.conf with max_ttl=86400 and ioctl 0x40046d2b";
    const after = "configured resolver settings with TTL and ioctl constant";
    const guarded = applyVerbatimGuard(before, after);
    expect(guarded).not.toBe(after);
    expect(guarded).toContain("[verbatim]");
    expect(guarded).toContain("/etc/unbound/unbound.conf");
    expect(guarded).toContain("max_ttl=86400");
    expect(guarded).toContain("0x40046d2b");
  });

  it("is a no-op when everything survived", () => {
    const before = "set ioctl 0x40046d2b on /dev/video0";
    const after = "set ioctl 0x40046d2b on /dev/video0 (done)";
    expect(applyVerbatimGuard(before, after)).toBe(after);
  });

  it("is a no-op when the source has no verbatim spans", () => {
    expect(applyVerbatimGuard("plain output only", "plain output")).toBe("plain output");
  });

  it("caps the tail length", () => {
    const paths = Array.from(
      { length: 30 },
      (_, i) => `/opt/svc${i}/very/deeply/nested/path/segment${i}/file${i}.conf`,
    ).join(" ");
    const guarded = applyVerbatimGuard(paths, "all settings applied", { maxSpans: 5 });
    const tail = guarded.slice(guarded.indexOf("[verbatim]"));
    expect(tail.length).toBeLessThan(400);
  });
});

// Tool-operation integrity (YAMATO, 2026-11-30): exit codes and tool names on
// call-log lines are verbatim-critical operation facts.
describe("tool-operation spans", () => {
  it("collects log-style exit codes", () => {
    const spans = extractVerbatimSpans(
      "deploy step failed exit code: 1; second attempt exited with status 2",
    );
    expect(spans).toContain("exit code: 1");
    expect(spans).toContain("exited with status 2");
  });

  it("collects tool names on call-log lines", () => {
    const spans = extractVerbatimSpans(
      "ran tool: bash then tool call: read_file and [tool] adb shell",
    );
    expect(spans).toContain("tool: bash");
    expect(spans).toContain("tool call: read_file");
    expect(spans).toContain("[tool] adb");
  });

  it("KEY=VALUE exit_code form stays unique (no double-count regression)", () => {
    // exit_code=127 is captured by the KEY=VALUE pattern; a second overlapping
    // pattern capturing the identical span would count it twice and wrongly
    // demote it to bulk-duplicated.
    const spans = extractVerbatimSpans("run failed exit_code=127");
    expect(spans).toContain("exit_code=127");
  });

  it("re-attaches dropped exit codes and tool names", () => {
    const before = "invoked tool: transmission-remote exit code: 1 timeout=30";
    const after = "the torrent client call failed after the configured wait";
    const guarded = applyVerbatimGuard(before, after);
    expect(guarded).toContain("[verbatim]");
    expect(guarded).toContain("tool: transmission-remote");
    expect(guarded).toContain("exit code: 1");
  });

  it("is a no-op when exit codes and tool names survive", () => {
    const before = "tool: bash exit code: 0";
    expect(applyVerbatimGuard(before, "tool: bash exit code: 0 (ok)")).toBe(
      "tool: bash exit code: 0 (ok)",
    );
  });
});
