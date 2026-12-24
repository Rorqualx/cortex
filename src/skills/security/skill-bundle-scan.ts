import { parseSkillFrontmatter, resolveSkillManifestMetadata } from "../loading/frontmatter.js";
import type { ParsedSkillFrontmatter } from "../types.js";
import { scanSkillContent, scanSource, type SkillScanFinding } from "./scanner.js";

export type SkillBundleScan = {
  critical: number;
  findings: SkillScanFinding[];
};

export function scanSkillFile(content: string, label: string): SkillScanFinding[] {
  return [...scanSkillContent(content, label), ...scanSource(content, label)];
}

export function scanSupportFilePath(path: string): SkillScanFinding[] {
  return scanSkillContent(path, "support-file-path").filter(
    (finding) => finding.ruleId === "literal-secret",
  );
}

// ── QW-4 (2026-12-24): SkillSpector-style static bundle checks ────────
//
// Two additional rule families, both warn-severity (surfaced, never blocking):
//
// 1. manifest-consistency — frontmatter vs bundle reality: relative file
//    references in the SKILL.md body must exist in the bundle, a present
//    metadata block must parse into an openclaw manifest object, and declared
//    capability classes must come from the recognized set.
// 2. capability-underdeclared — declaration-vs-usage: capability usage
//    markers (literal substrings only — linear in input size by construction,
//    per the RW-3 catastrophic-backtracking lesson) detected in the SKILL.md
//    body or support files must be declared in metadata.openclaw.capabilities.
//    The 2026-10-15 analysis (finding 12) recorded 59% of declarers
//    understating their capability footprint; this surfaces the gap at install
//    and library-publish time.

/** Capability classes recognized for declaration-vs-usage scanning. */
export const SKILL_DECLARED_CAPABILITY_CLASSES = [
  "shell-exec",
  "fs-write",
  "network-egress",
  "credential-access",
] as const;

export type SkillDeclaredCapabilityClass = (typeof SKILL_DECLARED_CAPABILITY_CLASSES)[number];

/**
 * Literal substring usage markers per capability class. Deliberately mirrors
 * the skill-forge capability-scan marker vocabulary (minus fs-read, which is
 * benign for this check) so both scanners agree on what "uses X" means.
 */
const CAPABILITY_USAGE_MARKERS: Readonly<Record<SkillDeclaredCapabilityClass, readonly string[]>> =
  {
    "shell-exec": [
      "child_process",
      "execSync",
      "spawnSync",
      "os.system",
      "popen(",
      "system(",
      "exec(",
      "spawn(",
      "bash -c",
      "sh -c",
    ],
    "fs-write": ["writeFile", "writeFileSync", "unlink", "rmdir", "os.remove", "tee ", "touch "],
    "network-egress": [
      "curl",
      "wget",
      "fetch(",
      "requests.get",
      "requests.post",
      "netcat",
      "ssh ",
      "scp ",
      "sftp ",
    ],
    "credential-access": ["process.env", "getenv(", "api_key", "SECRET_KEY", "password"],
  };

/** Markdown link targets, inline-code paths — both linear, no nested quantifiers. */
const MARKDOWN_LINK_TARGET_PATTERN = /\]\(([^)\s]+)\)/g;
const INLINE_CODE_SPAN_PATTERN = /`([^`\n]{1,200})`/g;
const RELATIVE_PATH_PREFIX = /^\.?\//u;

function lineOfIndex(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

/** Bundle-relative file references extracted from the SKILL.md body. */
function collectReferencedSupportPaths(content: string): string[] {
  const out = new Set<string>();
  const addReference = (raw: string, requiresPathShape: boolean): void => {
    const target = raw.trim();
    if (
      target.startsWith("#") ||
      target.startsWith("http:") ||
      target.startsWith("https:") ||
      target.startsWith("mailto:")
    ) {
      return;
    }
    const pathShaped =
      RELATIVE_PATH_PREFIX.test(target) || (target.includes("/") && !requiresPathShape);
    if (!pathShaped) {
      return;
    }
    const normalized = target.replace(/^\.\//u, "");
    if (normalized.length > 0 && !normalized.startsWith("/")) {
      out.add(normalized);
    }
  };
  for (const match of content.matchAll(MARKDOWN_LINK_TARGET_PATTERN)) {
    addReference(match[1] ?? "", false);
  }
  for (const match of content.matchAll(INLINE_CODE_SPAN_PATTERN)) {
    addReference(match[1] ?? "", true);
  }
  return [...out];
}

/** First line + marker evidence for a capability class in a text blob. */
function findCapabilityUsage(
  text: string,
  cls: SkillDeclaredCapabilityClass,
): { marker: string; line: number } | undefined {
  for (const marker of CAPABILITY_USAGE_MARKERS[cls]) {
    const index = text.indexOf(marker);
    if (index >= 0) {
      return { marker, line: lineOfIndex(text, index) };
    }
  }
  return undefined;
}

function scanManifestConsistency(
  content: string,
  supportFiles: readonly { path: string; content: string }[],
): SkillScanFinding[] {
  const findings: SkillScanFinding[] = [];
  let frontmatter: ParsedSkillFrontmatter;
  try {
    frontmatter = parseSkillFrontmatter(content);
  } catch (err) {
    findings.push({
      ruleId: "manifest-consistency",
      severity: "warn",
      file: "SKILL.md",
      line: 1,
      message: "SKILL.md frontmatter failed to parse",
      evidence: err instanceof Error ? err.message : "unknown frontmatter error",
    });
    return findings;
  }
  const metadataObjRaw =
    typeof frontmatter.metadata === "string" ? frontmatter.metadata : undefined;
  const metadata = resolveSkillManifestMetadata(frontmatter);
  if (metadataObjRaw && !metadata) {
    findings.push({
      ruleId: "manifest-consistency",
      severity: "warn",
      file: "SKILL.md",
      line: 1,
      message: "metadata block is present but resolves to no openclaw manifest object",
      evidence: "frontmatter metadata key did not parse into an openclaw manifest block",
    });
  }
  for (const declared of metadata?.capabilities ?? []) {
    if (!SKILL_DECLARED_CAPABILITY_CLASSES.includes(declared as SkillDeclaredCapabilityClass)) {
      findings.push({
        ruleId: "manifest-consistency",
        severity: "info",
        file: "SKILL.md",
        line: 1,
        message: "declared capability class is not recognized",
        evidence: declared,
      });
    }
  }
  const bundlePaths = new Set(supportFiles.map((file) => file.path.replace(/^\.\//u, "")));
  const bundleBasenames = new Set(supportFiles.map((file) => file.path.split("/").pop() ?? ""));
  for (const referenced of collectReferencedSupportPaths(content)) {
    const normalized = referenced.replace(/^\.\//u, "");
    if (bundlePaths.has(normalized) || bundleBasenames.has(normalized.split("/").pop() ?? "")) {
      continue;
    }
    findings.push({
      ruleId: "manifest-consistency",
      severity: "warn",
      file: "SKILL.md",
      line: 1,
      message: "referenced support file is missing from the bundle",
      evidence: normalized,
    });
  }
  return findings;
}

function scanCapabilityDeclaration(
  files: readonly { path: string; content: string }[],
  declared: ReadonlySet<string>,
): SkillScanFinding[] {
  const findings: SkillScanFinding[] = [];
  for (const cls of SKILL_DECLARED_CAPABILITY_CLASSES) {
    if (declared.has(cls)) {
      continue;
    }
    for (const file of files) {
      const usage = findCapabilityUsage(file.content, cls);
      if (usage) {
        findings.push({
          ruleId: "capability-underdeclared",
          severity: "warn",
          file: file.path,
          line: usage.line,
          message:
            "skill uses a capability class it does not declare in metadata.openclaw.capabilities",
          evidence: usage.marker,
        });
        break; // one finding per class; the marker names the first hit
      }
    }
  }
  return findings;
}

function scanBundleStaticChecks(
  content: string,
  supportFiles: readonly { path: string; content: string }[],
): SkillScanFinding[] {
  const files = [{ path: "SKILL.md", content }, ...supportFiles];
  const manifestFindings = scanManifestConsistency(content, supportFiles);
  let declared = new Set<string>();
  try {
    const metadata = resolveSkillManifestMetadata(parseSkillFrontmatter(content));
    declared = new Set((metadata?.capabilities ?? []).map((cls) => cls.trim().toLowerCase()));
  } catch {
    // unparseable frontmatter is already reported by scanManifestConsistency
  }
  return [...manifestFindings, ...scanCapabilityDeclaration(files, declared)];
}

export function scanSkillBundle(
  content: string,
  supportFiles: readonly { path: string; content: string }[] = [],
): SkillBundleScan {
  const findings = [
    ...scanSkillFile(content, "SKILL.md"),
    ...supportFiles.flatMap((file) => [
      ...scanSupportFilePath(file.path),
      ...scanSkillFile(file.content, file.path),
    ]),
    ...scanBundleStaticChecks(content, supportFiles),
  ];
  return {
    critical: findings.filter((finding) => finding.severity === "critical").length,
    findings,
  };
}

export function assertSkillBundleHasNoLiteralSecrets(scan: SkillBundleScan): void {
  const finding = scan.findings.find((entry) => entry.ruleId === "literal-secret");
  if (!finding) {
    return;
  }
  throw new Error(
    `Skill contains a recognized literal credential in ${finding.file}; replace it with a SecretRef or placeholder.`,
  );
}
