import type { ViteUserConfig } from "vitest/config";
// Fork-UI-ownership: does NOT import ui/config/control-ui-locales.ts or the Solid
// plugin from ui/vite.config.ts. Those are upstream-only UI the fork-UI-ownership
// policy drops; importing the locales module broke every vitest run on this branch
// until 85c151fc4c5a restored this file.
import { nonBrowserTestBasenamePattern } from "./vitest.include-patterns.ts";
import { createScopedVitestConfig } from "./vitest.scoped-config.ts";
import { getUiIsolatedTestFiles } from "./vitest.ui-isolated-paths.mjs";
import {
  controlUiE2eTestGlobs,
  controlUiTestGlobs,
  getUiNodeDrivenBrowserTestFiles,
  getUiTimingTestFiles,
} from "./vitest.ui-paths.mjs";

export function createUiVitestConfig(env?: Record<string, string | undefined>): ViteUserConfig {
  const includePatterns = [
    ...new Set(
      controlUiTestGlobs.map((pattern) =>
        pattern.replace(/\*\.test\.tsx?$/u, nonBrowserTestBasenamePattern),
      ),
    ),
    ...getUiNodeDrivenBrowserTestFiles(),
  ];
  const exclude = [
    ...controlUiE2eTestGlobs,
    ...getUiIsolatedTestFiles(),
    ...getUiTimingTestFiles(),
  ];
  const config = createScopedVitestConfig(includePatterns, {
    environment: "jsdom",
    env,
    exclude,
    excludeUnitFastTests: false,
    includeOpenClawRuntimeSetup: false,
    intersectIncludeFile: true,
    isolate: false,
    name: "ui",
    setupFiles: ["ui/src/test-helpers/dom.setup.ts"],
    useNonIsolatedRunner: true,
  });
  return config;
}

export default createUiVitestConfig();
