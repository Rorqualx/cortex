#!/usr/bin/env node
// Deterministic upstream-merge conflict resolver.
//
// Run INSIDE a worktree that is mid-merge (`git merge --no-commit upstream/main`).
// It applies the fork's standing ownership policy to the mechanical conflict classes
// and leaves everything that needs human judgment unmerged, with a report.
//
// Measured 2026-11-07 on the full 16.5k-commit delta: 6,886 unmerged paths -> 294.
//
// Policy, in order (first match wins):
//   1. ui/**                      fork owns the Control UI (Lit 3). Upstream migrated to
//                                 Solid 2 on the same paths, so upstream UI changes are
//                                 rejected wholesale: keep our file, keep our deletions,
//                                 drop their additions.
//   2. extensions/workboard/**    retired in the fork; the runtime lives in src/workboard.
//      src/workboard/**           fork owns the kernel: reject upstream additions.
//   3. generated/derived files    take theirs, then regenerate (the caller must run the
//                                 regeneration step; this script only unblocks the merge).
//      control-ui startup budget  EXCEPTION: keep ours, it measures the fork's own UI tree.
//   4. everything else            left unmerged and reported.
//
// Usage:
//   node scripts/upstream-merge-policy.mjs [--dry-run] [--worklist <path>]
//
// Never commits, never pushes, never builds. Idempotent: only touches unmerged paths.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const worklistPath = (() => {
  const i = argv.indexOf("--worklist");
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
})();

const git = (args, { allowFail = false } = {}) => {
  try {
    return execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 29 });
  } catch (err) {
    if (allowFail) return String(err?.stdout ?? "");
    throw err;
  }
};

// --- policy ----------------------------------------------------------------

const UI_OWNED = (f) => f === "ui" || f.startsWith("ui/");
const FORK_KERNEL = (f) => f.startsWith("extensions/workboard/") || f.startsWith("src/workboard/");

// Derived artifacts: never hand-merge, take upstream and regenerate afterwards.
const GENERATED = [
  /^pnpm-lock\.yaml$/,
  /^docs\/\.generated\//,
  /^docs\/\.i18n\//,
  /^apps\/\.i18n\//,
  /^config\/max-lines-baseline\.txt$/,
  /^config\/test-mock-exports-baseline\.txt$/,
  /^config\/test-lines-allocations\//,
];
// Keep ours: this baseline measures the fork's own (Lit) UI tree, not upstream's.
const GENERATED_KEEP_OURS = [/^config\/control-ui-startup-budget-baseline\.json$/];

const matchesAny = (f, pats) => pats.some((p) => p.test(f));

// --- read the merge state --------------------------------------------------

const UNMERGED = /^(DD|AU|UD|UA|DU|AA|UU) /;
function unmergedPaths() {
  const out = [];
  for (const line of git(["status", "--porcelain", "-z"]).split("\0")) {
    if (!line || !UNMERGED.test(line)) continue;
    out.push({ code: line.slice(0, 2), path: line.slice(3) });
  }
  return out;
}

const entries = unmergedPaths();
if (entries.length === 0) {
  process.stdout.write("no unmerged paths — nothing to do\n");
  process.exit(0);
}

// --- classify --------------------------------------------------------------

const act = { rm: [], ours: [], theirs: [], keep: [], residual: [] };

for (const { code, path } of entries) {
  if (UI_OWNED(path) || FORK_KERNEL(path)) {
    // "They added" / "we deleted" -> stay deleted. Content conflicts -> keep ours.
    if (code === "UA" || code === "DU" || code === "DD") act.rm.push(path);
    else if (code === "UD") act.keep.push(path); // they retired it, we still ship it
    else act.ours.push(path); // UU / AA / AU
    continue;
  }
  if (matchesAny(path, GENERATED_KEEP_OURS)) {
    act.ours.push(path);
    continue;
  }
  if (matchesAny(path, GENERATED)) {
    if (code === "DU" || code === "UA") act.theirs.push(path);
    else if (code === "UD") act.rm.push(path);
    else act.theirs.push(path);
    continue;
  }
  act.residual.push({ code, path });
}

// --- apply -----------------------------------------------------------------

const batch = (args, paths) => {
  for (let i = 0; i < paths.length; i += 200) {
    git([...args, "--", ...paths.slice(i, i + 200)], { allowFail: true });
  }
};

if (!dryRun) {
  if (act.rm.length) batch(["rm", "-q", "-f", "--ignore-unmatch"], act.rm);
  if (act.ours.length) {
    batch(["checkout", "--ours"], act.ours);
    batch(["add"], act.ours);
  }
  if (act.theirs.length) {
    batch(["checkout", "--theirs"], act.theirs);
    batch(["add"], act.theirs);
  }
  if (act.keep.length) batch(["add"], act.keep);
}

// --- owned-prefix reconciliation -------------------------------------------
//
// Conflict resolution alone is NOT enough for a prefix the fork owns by deletion.
// Upstream files the fork never had produce NO conflict, so git adds them cleanly and
// they leak into the owned tree. Measured 2026-11-07: after conflict resolution the
// staged `ui/` held 1,518 files against the fork's 1,292 — 226 stray upstream Solid
// files, plus 52 reanimated `extensions/workboard` files. (That is the same class as
// the documented "forgetting UA files -> 107 invisible tsgo:extensions errors" trap.)
//
// So force every owned prefix to match OURS exactly, then drop whatever is left over.
const OWNED_PREFIXES = ["ui", "extensions/workboard", "src/workboard"];

function reconcileOwnedPrefixes() {
  const before = OWNED_PREFIXES.map(
    (p) =>
      `${p}=${git(["diff", "--cached", "--name-only", "main", "--", p], { allowFail: true }).split("\n").filter(Boolean).length}`,
  );
  git(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...OWNED_PREFIXES], {
    allowFail: true,
  });
  git(["checkout", "main", "--", ...OWNED_PREFIXES], { allowFail: true });
  git(["clean", "-fdq", "--", ...OWNED_PREFIXES], { allowFail: true });
  const after = [];
  for (const p of OWNED_PREFIXES) {
    const drift = git(["diff", "--cached", "--name-only", "main", "--", p], { allowFail: true })
      .split("\n")
      .filter(Boolean).length;
    const dirty = git(["status", "--porcelain", "--", p], { allowFail: true })
      .split("\n")
      .filter(Boolean).length;
    after.push({ prefix: p, drift, dirty });
  }
  return { before, after };
}

const owned = dryRun ? null : reconcileOwnedPrefixes();

// --- report ----------------------------------------------------------------

const areaOf = (p) => {
  const s = p.split("/");
  if (s.length === 1) return "<root>";
  if (s.length === 2) return `${s[0]}/`;
  return `${s[0]}/${s[1]}/`;
};

const after = dryRun ? act.residual.map((r) => r) : unmergedPaths();
const byArea = new Map();
const byCode = new Map();
for (const e of after) {
  byArea.set(areaOf(e.path), (byArea.get(areaOf(e.path)) ?? 0) + 1);
  byCode.set(e.code, (byCode.get(e.code) ?? 0) + 1);
}

const lines = [
  "",
  `=== upstream-merge-policy ${dryRun ? "(DRY RUN)" : ""} ===`,
  `unmerged before: ${entries.length}`,
  `  rejected upstream (git rm):      ${act.rm.length}`,
  `  kept ours (checkout --ours):     ${act.ours.length}`,
  `  kept ours (delete/modify):       ${act.keep.length}`,
  `  took upstream (regenerate after):${act.theirs.length}`,
  `RESIDUAL needing judgment:         ${after.length}`,
  "  by code: " +
    [...byCode.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${v}`)
      .join(" "),
  "  by area:",
  ...[...byArea.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `    ${String(v).padStart(4)}  ${k}`),
  "",
];
if (owned) {
  lines.push("owned-prefix reconciliation (forced to ours):");
  for (const o of owned.after) {
    lines.push(
      `    ${o.prefix}: drift-vs-main=${o.drift} dirty=${o.dirty}` +
        (o.drift || o.dirty ? "  <-- NOT CLEAN" : ""),
    );
  }
  lines.push("");
}
process.stdout.write(lines.join("\n"));

if (worklistPath) {
  writeFileSync(worklistPath, after.map((e) => `${e.code}|${e.path}`).join("\n") + "\n");
  process.stdout.write(`worklist: ${worklistPath}\n`);
}

if (act.theirs.length) {
  process.stdout.write(
    "\nREGENERATE after resolving (took upstream's copy):\n" +
      act.theirs.map((f) => `  ${f}`).join("\n") +
      "\n",
  );
}

const ownedUnclean = owned ? owned.after.some((o) => o.drift > 0 || o.dirty > 0) : false;
if (ownedUnclean) {
  process.stderr.write(
    "\nFAIL: an owned prefix did not reconcile to ours — do not commit this merge\n",
  );
  process.exit(3);
}
process.exit(after.length === 0 ? 0 : 1);
