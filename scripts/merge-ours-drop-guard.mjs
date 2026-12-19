#!/usr/bin/env node
// scripts/merge-ours-drop-guard.mjs
//
// Post-merge guard against silent merge=ours drops of fork-side work.
//
// A merge=ours rule in .gitattributes makes git keep OUR side of any path
// that BOTH sides modified since the merge base. When theirs is fork work
// that must land (cron-work, cron archives, promote/fork-delta branches),
// that resolution silently discards their changes: the merge succeeds, the
// commit exists, the feature is just gone.
//
// Real case: 2026-12-12, merge fbbbde809622 (cron-archive/2026-11-17-af76181ce3d
// into the backlog landing line). longterm-typed.ts was modified on BOTH sides;
// the extensions/memory-l3/** merge=ours rule kept the implementation-less ours
// side, and the ARCH-1 promotedFacts implementation vanished while its tests
// landed — pre-redding the memory-l3 family for a week+ (2026-12-19 investigation).
//
// Usage:
//   node scripts/merge-ours-drop-guard.mjs [<merge-commit>] [--theirs <ref>] [--report-only]
//
//   <merge-commit>   commit to audit (default HEAD). Non-merges pass trivially.
//   --theirs <ref>   the side whose changes must land (resolved against the
//                    merge parents; default = second parent).
//   --report-only    print the analysis but never fail — for upstream merges,
//                    where keeping ours is the rule's intent.
//
// Exit codes: 0 = clean (or report-only); 3 = silent drops found (listed);
//             1 = usage/rev error.

import { execSync } from "node:child_process";

function git(args) {
  try {
    return execSync("git " + args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch (err) {
    return null;
  }
}

function parseArgs(argv) {
  const a = { commit: "HEAD", theirs: null, reportOnly: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--theirs") a.theirs = argv[++i];
    else if (argv[i] === "--report-only") a.reportOnly = true;
    else if (argv[i].indexOf("--") !== 0) a.commit = argv[i];
    else {
      console.error("merge-ours-drop-guard: unknown flag " + argv[i]);
      process.exit(1);
    }
  }
  return a;
}

// merge=ours path patterns from .gitattributes at <commit>.
function mergeOursPatterns(commit) {
  const text = git("show " + commit + ":.gitattributes");
  if (!text) return [];
  const pats = [];
  for (const line of text.split("\n")) {
    if (line.charAt(0) === "#") continue;
    const fields = line.trim().split(/\s+/);
    const pat = fields[0];
    if (pat && fields.slice(1).some((f) => f.indexOf("merge=ours") === 0)) {
      pats.push(pat);
    }
  }
  return pats;
}

// gitattributes pattern -> path predicate (dir/**, dir/, exact, * forms).
function pathMatches(pat, p) {
  if (pat.endsWith("/**")) {
    const prefix = pat.slice(0, -3);
    return p === prefix || p.startsWith(prefix + "/");
  }
  if (pat.endsWith("/")) {
    return p.startsWith(pat);
  }
  if (pat.indexOf("*") >= 0) {
    const parts = pat.split("*");
    if (parts.length === 1) return p === pat;
    if (!p.startsWith(parts[0]) || !p.endsWith(parts[parts.length - 1])) return false;
    let idx = parts[0].length;
    for (let i = 1; i < parts.length - 1; i++) {
      const found = p.indexOf(parts[i], idx);
      if (found < 0) return false;
      idx = found + parts[i].length;
    }
    const tail = parts[parts.length - 1];
    return idx <= p.length - tail.length;
  }
  return p === pat;
}

function diffNames(a, b) {
  const out = git("diff --name-only " + a + " " + b);
  return out ? out.split("\n").filter(Boolean) : [];
}

const args = parseArgs(process.argv.slice(2));
const commit = git("rev-parse --verify " + args.commit + "^{commit}");
if (!commit) {
  console.error("merge-ours-drop-guard: cannot resolve commit " + args.commit);
  process.exit(1);
}

const parents = (git("show -s --format=%P " + commit) || "").split(/\s+/).filter(Boolean);
if (parents.length < 2) {
  console.log("merge-ours-drop-guard: " + args.commit + " is not a merge; nothing to check.");
  process.exit(0);
}

let theirs = parents[1];
if (args.theirs) {
  const resolved = git("rev-parse --verify " + args.theirs + "^{commit}");
  if (!resolved) {
    console.error("merge-ours-drop-guard: cannot resolve --theirs " + args.theirs);
    process.exit(1);
  }
  if (resolved === parents[0]) theirs = parents[0];
  else if (resolved !== parents[1]) {
    console.error(
      "merge-ours-drop-guard: --theirs " + args.theirs + " is not a parent of " + args.commit,
    );
    process.exit(1);
  }
}
const ours = theirs === parents[0] ? parents[1] : parents[0];
const base = git("merge-base " + ours + " " + theirs);
if (!base) {
  console.error("merge-ours-drop-guard: no merge base; cannot audit.");
  process.exit(1);
}

const patterns = mergeOursPatterns(commit);
console.log("merge-ours-drop-guard: " + commit.slice(0, 12));
console.log(
  "  ours=" + ours.slice(0, 12) + " theirs=" + theirs.slice(0, 12) + " base=" + base.slice(0, 12),
);
console.log("  merge=ours patterns: " + patterns.length);
if (patterns.length === 0) {
  console.log("  no merge=ours rules; nothing to check.");
  process.exit(0);
}

const changedByTheirs = new Set(
  diffNames(base, theirs).filter((p) => patterns.some((pat) => pathMatches(pat, p))),
);
const resultVsTheirs = new Set(diffNames(commit, theirs));
const resultVsOurs = new Set(diffNames(commit, ours));

// A drop: theirs changed the path since base; the merge result differs from
// theirs; the merge result matches ours — the theirs-side change was
// silently discarded by the merge=ours resolution.
const dropped = [...changedByTheirs].filter((p) => resultVsTheirs.has(p) && !resultVsOurs.has(p));

console.log("  theirs-changed protected paths: " + changedByTheirs.size);
if (dropped.length === 0) {
  console.log("  no silent drops.");
  process.exit(0);
}

console.log(
  "  SILENT DROPS (" + dropped.length + ") — theirs-side changes lost on merge=ours paths:",
);
for (const p of dropped.slice(0, 50)) {
  const oursBlob = git('rev-parse "' + ours + ":" + p + '"') || "(absent)";
  const theirsBlob = git('rev-parse "' + theirs + ":" + p + '"') || "(absent)";
  const mergedBlob = git('rev-parse "' + commit + ":" + p + '"') || "(absent)";
  console.log("    " + p);
  console.log(
    "      ours=" +
      oursBlob.slice(0, 12) +
      " theirs=" +
      theirsBlob.slice(0, 12) +
      " merged=" +
      mergedBlob.slice(0, 12) +
      " (merged==ours, theirs LOST)",
  );
}
if (dropped.length > 50) console.log("    … and " + (dropped.length - 50) + " more");
if (args.reportOnly) {
  console.log("  (--report-only: reported, not failing)");
  process.exit(0);
}
process.exit(3);
