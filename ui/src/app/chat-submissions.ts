// Fork-ui boundary stub (upstream-merge humpback 2026-12-19).
// Upstream's non-ui code (test helpers, gateway tests) imports this module, but the
// fork's ui never adopted upstream's chat/context graph (ui/ is fork-owned and the
// upstream delta was dropped by policy). This stub keeps those imports resolving
// under the strict tsgo suites with permissive types; runtime use throws so a fork
// test that reaches it fails with a named boundary instead of a resolution error.
// Do not build fork features on this module.

export function createChatSubmissions(..._args: any[]): any {
  throw new Error("fork ui boundary stub: createChatSubmissions is not implemented in this fork");
}

export function retireInitialChatSubmission(..._args: any[]): void {
  throw new Error(
    "fork ui boundary stub: retireInitialChatSubmission is not implemented in this fork",
  );
}
