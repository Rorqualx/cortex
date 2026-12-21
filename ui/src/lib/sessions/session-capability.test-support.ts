// Fork-ui boundary stub (upstream-merge humpback 2026-12-19).
// Upstream's non-ui code (test helpers, gateway tests) imports this module, but the
// fork's ui never adopted upstream's chat/context graph (ui/ is fork-owned and the
// upstream delta was dropped by policy). This stub keeps those imports resolving
// under the strict tsgo suites with permissive types; runtime use throws so a fork
// test that reaches it fails with a named boundary instead of a resolution error.
// Do not build fork features on this module.

export function createGatewayHarness(..._args: any[]): any {
  throw new Error("fork ui boundary stub: createGatewayHarness is not implemented in this fork");
}

export function createSessionCapabilityFixture(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: createSessionCapabilityFixture is not implemented in this fork",
  );
}

export function createTestSessionCapability(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: createTestSessionCapability is not implemented in this fork",
  );
}

export function sessionsResult(..._args: any[]): any {
  throw new Error("fork ui boundary stub: sessionsResult is not implemented in this fork");
}
