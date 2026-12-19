import type { FilterPattern, Plugin } from "vite";

export function controlUiSolidPlugin(_include: FilterPattern = /\.[jt]sx$/u): Plugin[] {
  return [];
}
