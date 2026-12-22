// Control UI config module wires vite behavior.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import type { Plugin, UserConfig } from "vite";
import { CONTROL_UI_BROWSER_ALIASES } from "./config/control-ui-browser-aliases.ts";
import { controlUiCodeSplitting } from "./config/control-ui-chunking.ts";
import { normalizeControlUiBuildInfo } from "./src/build-info-normalizers.ts";
import type { ControlUiBuildInfo } from "./src/build-info.ts";

const CONTROL_UI_BUILD_ID_ATTRIBUTE = "data-openclaw-control-ui-build-id";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const outDir = path.resolve(here, "../dist/control-ui");
const require = createRequire(import.meta.url);
const json5EsmPath = require.resolve("json5/dist/index.mjs");
type ControlUiViteAlias = {
  find: string | RegExp;
  replacement: string;
};
const commonJsOptimizeDeps = [
  "highlight.js/lib/core",
  "highlight.js/lib/languages/bash",
  "highlight.js/lib/languages/cpp",
  "highlight.js/lib/languages/css",
  "highlight.js/lib/languages/diff",
  "highlight.js/lib/languages/go",
  "highlight.js/lib/languages/java",
  "highlight.js/lib/languages/javascript",
  "highlight.js/lib/languages/json",
  "highlight.js/lib/languages/markdown",
  "highlight.js/lib/languages/python",
  "highlight.js/lib/languages/rust",
  "highlight.js/lib/languages/typescript",
  "highlight.js/lib/languages/xml",
  "highlight.js/lib/languages/yaml",
] as const;
// npm excludes dist/**/*.map; sidecars would bypass that rule and ship source
// maps that the browser never needs during normal runtime.
const controlUiPrecompressedAssetExtensions = new Set([
  ".css",
  ".js",
  ".json",
  ".svg",
  ".txt",
  ".wasm",
  ".webmanifest",
]);

export function createControlUiPrecompressedAssetVariants(
  fileName: string,
  source: string | Uint8Array,
): Array<{ fileName: string; source: Buffer }> {
  if (
    !fileName.startsWith("assets/") ||
    !controlUiPrecompressedAssetExtensions.has(path.extname(fileName).toLowerCase())
  ) {
    return [];
  }
  const body = typeof source === "string" ? Buffer.from(source) : Buffer.from(source);
  return [
    {
      fileName: `${fileName}.br`,
      source: brotliCompressSync(body, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 },
      }),
    },
    {
      fileName: `${fileName}.gz`,
      source: gzipSync(body, { level: 9 }),
    },
  ];
}

function normalizeBase(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "/";
  }
  if (trimmed === "./") {
    return "./";
  }
  if (trimmed.endsWith("/")) {
    return trimmed;
  }
  return `${trimmed}/`;
}

function readPackageVersion(): string | null {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

function readGitCommit(): string | null {
  try {
    const raw = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return raw.trim() || null;
  } catch {
    return null;
  }
}

function readGitBranch(): string | null {
  try {
    const raw = execFileSync("git", ["-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return raw.trim() || null;
  } catch {
    return null;
  }
}

function readGitCommitTimestamp(commit: string): string | null {
  try {
    const raw = execFileSync("git", ["-C", repoRoot, "show", "-s", "--format=%ct", commit], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const seconds = Number.parseInt(raw.trim(), 10);
    const date = new Date(seconds * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  } catch {
    return null;
  }
}

function readGitDirty(): boolean | null {
  try {
    const raw = execFileSync("git", ["-C", repoRoot, "status", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return Boolean(raw.trim());
  } catch {
    return null;
  }
}

type ControlUiBuildInfoSources = {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  readPackageVersion?: () => string | null;
  readGitCommit?: () => string | null;
  readGitCommitTimestamp?: (commit: string) => string | null;
  readGitBranch?: () => string | null;
  readGitDirty?: () => boolean | null;
};

function normalizeBuildTimestamp(value: string | undefined, now: () => Date): string | null {
  const explicit = value?.trim();
  if (explicit) {
    const timestamp = normalizeControlUiBuildInfo({ builtAt: explicit }).builtAt;
    if (!timestamp) {
      throw new Error(
        "OPENCLAW_BUILD_TIMESTAMP must be a valid UTC ISO-8601 timestamp ending in Z",
      );
    }
    return timestamp;
  }
  const candidate = now();
  return Number.isNaN(candidate.getTime()) ? null : candidate.toISOString();
}

export function resolveControlUiBuildInfo(
  sources: ControlUiBuildInfoSources = {},
): ControlUiBuildInfo {
  const env = sources.env ?? process.env;
  const version = (sources.readPackageVersion ?? readPackageVersion)();
  const explicitCommitSource = [
    { name: "GIT_COMMIT", value: env.GIT_COMMIT?.trim() },
    { name: "GIT_SHA", value: env.GIT_SHA?.trim() },
  ].find((source) => source.value);
  const explicitCommit = explicitCommitSource?.value;
  const envCommit = explicitCommit
    ? normalizeControlUiBuildInfo({ commit: explicitCommit }).commit
    : null;
  if (explicitCommitSource && !envCommit) {
    throw new Error(`${explicitCommitSource.name} must be a full 40-character hexadecimal SHA`);
  }
  const gitCommit = explicitCommit ? null : (sources.readGitCommit ?? readGitCommit)();
  const normalizedGitCommit = normalizeControlUiBuildInfo({ commit: gitCommit }).commit;
  if (gitCommit?.trim() && !normalizedGitCommit) {
    throw new Error("git rev-parse HEAD must return a full 40-character hexadecimal SHA");
  }
  // GITHUB_SHA names the workflow invocation and can differ from a checked-out tag.
  const githubCommit = explicitCommit || gitCommit?.trim() ? null : env.GITHUB_SHA?.trim();
  const normalizedGithubCommit = normalizeControlUiBuildInfo({ commit: githubCommit }).commit;
  if (githubCommit && !normalizedGithubCommit) {
    throw new Error("GITHUB_SHA must be a full 40-character hexadecimal SHA");
  }
  const commit = envCommit ?? normalizedGitCommit ?? normalizedGithubCommit;
  // Commit time is advisory identity like branch/dirty: read from the local
  // object store for the exact embedded commit, null when no checkout has it
  // (e.g. GITHUB_SHA-only builds). It must never block a build.
  const commitAt = commit
    ? normalizeControlUiBuildInfo({
        commitAt: (sources.readGitCommitTimestamp ?? readGitCommitTimestamp)(commit),
      }).commitAt
    : null;
  const builtAt = normalizeBuildTimestamp(
    env.OPENCLAW_BUILD_TIMESTAMP,
    sources.now ?? (() => new Date()),
  );
  // Branch/dirty identity is advisory: the readers return null instead of
  // throwing, so malformed environment or Git state never blocks a build.
  // Tags must not be presented as branches in GitHub-built artifacts.
  const githubBranch = env.GITHUB_REF_TYPE === "branch" ? env.GITHUB_REF_NAME : null;
  const branch =
    normalizeControlUiBuildInfo({ branch: env.GIT_BRANCH }).branch ??
    normalizeControlUiBuildInfo({ branch: githubBranch }).branch ??
    normalizeControlUiBuildInfo({ branch: (sources.readGitBranch ?? readGitBranch)() }).branch;
  const dirty = (sources.readGitDirty ?? readGitDirty)();
  const metadata = { version, commit, builtAt };
  const explicitBuildId = env.OPENCLAW_CONTROL_UI_BUILD_ID?.trim();
  return {
    ...metadata,
    commitAt,
    branch,
    dirty,
    buildId: normalizeControlUiBuildInfo(
      explicitBuildId ? { ...metadata, buildId: explicitBuildId } : metadata,
    ).buildId,
  };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sortTsconfigPathEntries(entries: Array<[string, unknown]>): Array<[string, unknown]> {
  return entries.toSorted(([left], [right]) => {
    const leftPrefixLength = left.includes("*") ? left.indexOf("*") : left.length;
    const rightPrefixLength = right.includes("*") ? right.indexOf("*") : right.length;
    if (leftPrefixLength !== rightPrefixLength) {
      return rightPrefixLength - leftPrefixLength;
    }
    return right.length - left.length || left.localeCompare(right);
  });
}

function resolveTsconfigTargetPath(target: string): string {
  return path.resolve(repoRoot, target.replace(/^\.\//, ""));
}

function resolveTsconfigPathAlias(key: string, target: string): ControlUiViteAlias | null {
  const keyWildcardIndex = key.indexOf("*");
  const targetWildcardIndex = target.indexOf("*");
  if (keyWildcardIndex === -1 || targetWildcardIndex === -1) {
    if (keyWildcardIndex !== -1 || targetWildcardIndex !== -1) {
      return null;
    }
    return {
      find: key,
      replacement: resolveTsconfigTargetPath(target),
    };
  }

  if (
    key.slice(keyWildcardIndex + 1).includes("*") ||
    target.slice(targetWildcardIndex + 1).includes("*")
  ) {
    return null;
  }

  // Match only names the target directory actually contains. tsconfig carries a
  // catch-all `"@openclaw/*": ["./extensions/*"]`, which equally matches the
  // published `@openclaw/*` npm dependencies (fs-safe, retry, ...). Aliasing one
  // of those to a nonexistent extensions/<id> kills the Control UI build with
  // UNLOADABLE_DEPENDENCY as soon as anything it imports reaches that package —
  // which is how a src-side refactor upstream can break a ui/ tree that never
  // changed. Enumerating keeps local extension packages aliased and lets real
  // dependencies fall through to node resolution.
  const names = listWildcardAliasNames(resolveTsconfigTargetPath(target));
  if (names.length === 0) {
    return null;
  }
  const prefix = key.slice(0, keyWildcardIndex);
  const suffix = key.slice(keyWildcardIndex + 1);
  const alternation = names.map((name) => escapeRegExp(name)).join("|");
  return {
    find: new RegExp(
      `^${escapeRegExp(prefix)}((?:${alternation})(?:/.+)?)${escapeRegExp(suffix)}$`,
    ),
    replacement: resolveTsconfigTargetPath(target).replace("*", "$1"),
  };
}

/**
 * The names a wildcard target can legitimately match. Both shapes occur in
 * tsconfig: `packages/net-policy/src/*` matches modules (`ip` -> `ip.ts`), while
 * `extensions/*` matches package directories, so file stems and directory names
 * both count.
 */
function listWildcardAliasNames(target: string): string[] {
  const root = target.replace(/[\\/]?\*.*$/u, "");
  try {
    const names = fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name.startsWith(".")) {
        return [];
      }
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        return [entry.name];
      }
      return entry.isFile() ? [entry.name.replace(/\.[^.]+$/u, "")] : [];
    });
    return [...new Set(names)];
  } catch {
    return [];
  }
}

function sourcePackageAlias(packageId: string, subpath?: string): ControlUiViteAlias {
  return {
    find: `@openclaw/${packageId}${subpath ? `/${subpath}` : ""}`,
    replacement: path.join(
      repoRoot,
      "packages",
      packageId,
      "src",
      ...(subpath ? subpath.split("/") : ["index"]).map((part, index, parts) =>
        index === parts.length - 1 ? `${part}.ts` : part,
      ),
    ),
  };
}

export function resolveSourcePackageAliasesForVite(): ControlUiViteAlias[] {
  return [
    sourcePackageAlias("normalization-core", "agent-id"),
    sourcePackageAlias("normalization-core", "code-points"),
    sourcePackageAlias("normalization-core", "error-coercion"),
    sourcePackageAlias("normalization-core", "expect"),
    sourcePackageAlias("normalization-core", "grapheme"),
    sourcePackageAlias("normalization-core", "json-coercion"),
    sourcePackageAlias("normalization-core", "json-schema"),
    sourcePackageAlias("normalization-core", "markdown-plain-text"),
    sourcePackageAlias("normalization-core", "number-coercion"),
    sourcePackageAlias("normalization-core", "phone-presentation"),
    sourcePackageAlias("normalization-core", "record-coerce"),
    sourcePackageAlias("normalization-core", "result"),
    sourcePackageAlias("normalization-core", "stable-stringify"),
    sourcePackageAlias("normalization-core", "string-coerce"),
    sourcePackageAlias("normalization-core", "session-key-comparison"),
    sourcePackageAlias("normalization-core", "string-normalization"),
    sourcePackageAlias("normalization-core", "stringified-error"),
    sourcePackageAlias("normalization-core", "utf16-slice"),
    sourcePackageAlias("normalization-core", "uuid"),
    sourcePackageAlias("normalization-core"),
    sourcePackageAlias("session-url-contract", "parse"),
    sourcePackageAlias("session-url-contract", "share-build"),
    sourcePackageAlias("session-url-contract", "public-share"),
    sourcePackageAlias("session-url-contract", "session-key-normalization"),
    sourcePackageAlias("session-url-contract"),
    sourcePackageAlias("workboard-contract"),
  ];
}

export function resolveExternalPackageAliasesForVite(
  resolvePackage: (specifier: string) => string = require.resolve,
): ControlUiViteAlias[] {
  const packageRoot = (specifier: string) =>
    path.dirname(resolvePackage(`${specifier}/package.json`));
  return [
    {
      find: "@openclaw/libterminal/browser",
      replacement: path.join(packageRoot("@openclaw/libterminal"), "dist/browser.js"),
    },
    {
      find: "@openclaw/uirouter",
      replacement: path.join(packageRoot("@openclaw/uirouter"), "dist/index.js"),
    },
    // Dedupe the markdown parser for the browser bundle. The fork UI pins
    // markdown-it 14.2.0 while packages/markdown-core resolves 15.0.0 from its
    // own scope; without this alias any browser-reachable markdown-core module
    // (e.g. image-spans via src/media/parse) bundles a second full markdown-it
    // copy into the startup path (+42 KiB gzip on 2026-09-04). The alias keeps
    // ONE instance (the UI's pin) for the browser; server resolution is
    // unchanged. Rollup alias matching is exact-or-subpath, so
    // markdown-it-task-lists and friends are unaffected.
    {
      find: "markdown-it",
      replacement: path.join(packageRoot("markdown-it"), "index.mjs"),
    },
  ];
}

export function resolveTsconfigPathAliasesForVite(): ControlUiViteAlias[] {
  const raw = fs.readFileSync(path.join(repoRoot, "tsconfig.json"), "utf8");
  const parsed = JSON.parse(raw) as {
    compilerOptions?: { paths?: Record<string, unknown> };
  };
  const paths = parsed.compilerOptions?.paths;
  if (!paths) {
    return [];
  }

  return sortTsconfigPathEntries(Object.entries(paths)).flatMap(([key, targets]) => {
    if (!Array.isArray(targets) || typeof targets[0] !== "string") {
      return [];
    }
    const alias = resolveTsconfigPathAlias(key, targets[0]);
    return alias ? [alias] : [];
  });
}

function normalizeViteImporterPath(importer: string): string {
  return path.normalize(importer.replace(/[?#].*$/u, ""));
}

export function controlUiBrowserOnlySharedModuleAliases(): Plugin {
  // Fork-owned UI layout: the browser redactor lives under src/ui/, not
  // upstream's rearchitected src/lib/. Pointing this at src/lib/ fails the
  // Vite build with UNLOADABLE_DEPENDENCY, which no tsgo lane can catch.
  // The pairs come from CONTROL_UI_BROWSER_ALIASES so the boundary checker
  // models exactly the swaps this build performs.
  const aliasesByImporter = new Map<string, Map<string, string>>();
  for (const alias of CONTROL_UI_BROWSER_ALIASES) {
    const importerPath = path.join(repoRoot, alias.importer);
    const bySource = aliasesByImporter.get(importerPath) ?? new Map<string, string>();
    bySource.set(alias.source, path.join(repoRoot, alias.replacement));
    aliasesByImporter.set(importerPath, bySource);
  }
  return {
    name: "control-ui-browser-only-shared-module-aliases",
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer) {
        return null;
      }
      return aliasesByImporter.get(normalizeViteImporterPath(importer))?.get(source) ?? null;
    },
  };
}

function controlUiServiceWorkerBuildIdPlugin(buildId: string): Plugin {
  // scripts/ui.mts builds into a staging directory via --outDir; honor it.
  let buildOutDir = outDir;
  return {
    name: "control-ui-service-worker-build-id",
    apply: "build",
    configResolved(config) {
      buildOutDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(buildOutDir, "sw.js");
      const publicSwPath = path.join(here, "public/sw.js");
      const source = fs.readFileSync(publicSwPath, "utf8");
      const placeholder = '"__OPENCLAW_CONTROL_UI_BUILD_ID__"';
      const updated = source.replace(placeholder, JSON.stringify(buildId));
      if (updated === source) {
        throw new Error(`Control UI service worker build id placeholder missing in ${swPath}`);
      }
      fs.mkdirSync(buildOutDir, { recursive: true });
      fs.writeFileSync(swPath, updated);
    },
  };
}

function controlUiPrecompressedAssetsPlugin(): Plugin {
  return {
    name: "control-ui-precompressed-assets",
    apply: "build",
    writeBundle(options, bundle) {
      // scripts/ui.mts builds into a staging directory via --outDir; honor it.
      const bundleDir = options.dir ?? outDir;
      // Fork (upstream-merge humpback 2026-12-21): also emit the assets/gzip.list
      // manifest that scripts/check-control-ui-precompressed-assets.mts verifies.
      // Upstream's vite config writes it alongside the sidecars; the fork config had
      // only the sidecar half, so the merged check crashed with ENOENT and failed
      // ui:build. Mirror upstream's manifest: the .gz sidecar's source path, relative
      // to the output directory, one per line, sorted.
      const gzipAssets: string[] = [];
      for (const output of Object.values(bundle)) {
        // Vite's post-build import analysis rewrites lazy preload markers in a
        // later generateBundle hook. Read from disk here so sidecars always
        // encode the exact final bytes that the identity response serves.
        const source = fs.readFileSync(path.join(bundleDir, output.fileName));
        for (const variant of createControlUiPrecompressedAssetVariants(output.fileName, source)) {
          fs.writeFileSync(path.join(bundleDir, variant.fileName), variant.source);
          if (variant.fileName.endsWith(".gz")) {
            gzipAssets.push(output.fileName);
          }
        }
      }
      fs.writeFileSync(path.join(bundleDir, "assets/gzip.list"), gzipAssets.toSorted().join("\n"));
    },
  };
}

function collectControlUiPublicAssetsHash(publicDir: string): string {
  const hash = createHash("sha256");
  const visit = (directory: string) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .toSorted((a, b) => a.name.localeCompare(b.name))) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(filePath);
        continue;
      }
      const assetPath = path.relative(publicDir, filePath).split(path.sep).join("/");
      if (entry.name.endsWith(".map") || assetPath === "sw.js") {
        continue;
      }
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error(`Unsafe Control UI build asset: ${filePath}`);
      }
      const source = fs.readFileSync(filePath);
      const digest = createHash("sha256").update(source).digest("hex");
      hash.update(`${assetPath}\0${source.byteLength}\0${digest}\n`);
    }
  };
  visit(publicDir);
  return hash.digest("hex");
}

function controlUiBuildIdAttributePlugin(buildId: string): Plugin {
  let buildOutDir = outDir;
  return {
    name: "control-ui-build-id-attribute",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      buildOutDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const htmlPath = path.join(buildOutDir, "index.html");
      const cacheId = `${buildId}-${collectControlUiPublicAssetsHash(path.join(here, "public"))}`;
      const html = fs
        .readFileSync(htmlPath, "utf8")
        .replace(new RegExp(` ${CONTROL_UI_BUILD_ID_ATTRIBUTE}="[^"]*"`, "u"), "");
      if (!/<html\b/iu.test(html)) {
        throw new Error(`Control UI index has no <html> element in ${htmlPath}`);
      }
      fs.writeFileSync(
        htmlPath,
        html.replace(/<html\b/iu, `<html ${CONTROL_UI_BUILD_ID_ATTRIBUTE}="${cacheId}"`),
      );
    },
  };
}

export default function controlUiViteConfig(): UserConfig {
  const envBase = process.env.OPENCLAW_CONTROL_UI_BASE_PATH?.trim();
  const base = envBase ? normalizeBase(envBase) : "./";
  const bootstrapConfigPath =
    base === "./" ? "/control-ui-config.json" : `${base}control-ui-config.json`;
  const buildInfo = resolveControlUiBuildInfo();
  return {
    base,
    define: {
      "globalThis.OPENCLAW_CONTROL_UI_BUILD_INFO": JSON.stringify(buildInfo),
    },
    publicDir: path.resolve(here, "public"),
    optimizeDeps: {
      include: [
        "ipaddr.js",
        "lit/directives/repeat.js",
        "markdown-it-task-lists",
        ...commonJsOptimizeDeps,
      ],
    },
    resolve: {
      alias: [
        { find: "json5", replacement: json5EsmPath },
        ...resolveExternalPackageAliasesForVite(),
        ...resolveSourcePackageAliasesForVite(),
        ...resolveTsconfigPathAliasesForVite(),
      ],
    },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: true,
      rolldownOptions: {
        // Explicit groups do not absorb each other's dependencies. These settings
        // preserve execution order while keeping the startup chunks bounded.
        preserveEntrySignatures: "allow-extension",
        output: {
          codeSplitting: controlUiCodeSplitting,
          strictExecutionOrder: true,
        },
      },
      // Keep CI/onboard logs clean; the app chunk is split into stable runtime buckets above.
      chunkSizeWarningLimit: 1024,
    },
    server: {
      host: true,
      port: 5173,
      strictPort: true,
    },
    plugins: [
      controlUiBrowserOnlySharedModuleAliases(),
      controlUiPrecompressedAssetsPlugin(),
      controlUiServiceWorkerBuildIdPlugin(buildInfo.buildId),
      controlUiBuildIdAttributePlugin(buildInfo.buildId),
      {
        name: "control-ui-dev-stubs",
        configureServer(server) {
          server.middlewares.use(bootstrapConfigPath, (_req, res) => {
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({
                basePath: "/",
                assistantName: "",
                assistantAvatar: "",
              }),
            );
          });
        },
      },
    ],
  };
}
