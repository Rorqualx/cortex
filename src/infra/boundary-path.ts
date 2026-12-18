import path from "node:path";
import { resolvePathViaExistingAncestorSync as resolvePathViaExistingAncestorSyncRaw } from "@openclaw/fs-safe/advanced";
import { safeRealpathSync } from "@openclaw/fs-safe/path";
import { runInDetachedAsyncContext } from "../shared/detached-async-context.js";
import fs from "node:fs";
export { safeRealpathSync } from "@openclaw/fs-safe/path";

export function resolvePathViaExistingAncestorSync(targetPath: string): string {
  return runInDetachedAsyncContext(() => resolvePathViaExistingAncestorSyncRaw(targetPath));
}

export function resolveRealpathOrAbsolute(value: string): string {
  return safeRealpathSync(value) ?? path.resolve(value);
}

export { resolveRootPath, resolveRootPathSync } from "@openclaw/fs-safe/advanced";

export function resolveIdentityPathViaExistingAncestorSync(targetPath: string): string {
  const fallback = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = fallback;

  while (true) {
    try {
      // Identity aliases must converge even after an intermediate realpath failure,
      // or ownership and lock callers can split one resource into separate identities.
      return path.join(fs.realpathSync.native(cursor), ...missingSegments.toReversed());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return fallback;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}
