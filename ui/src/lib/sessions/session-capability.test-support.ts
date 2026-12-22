// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; exports widened 2026-12-21
// after the 03:44Z proof round 3).
// Upstream's non-ui code (gateway server-method tests) and the fork's ui session tests
// import this module, but the fork's ui never adopted upstream's session-capability
// graph (ui/ is fork-owned and the upstream delta was dropped by policy). This stub
// keeps those imports resolving under the strict tsgo suites with permissive types;
// runtime use throws so a fork test that reaches it fails with a named boundary
// instead of a resolution error. The fork's observed importer set uses five named
// harness constructors; all are variadic any-in/any-out.
// Do not build fork features on this module.

export function createGatewayHarness(..._args: any[]): any {
  throw new Error("fork ui boundary stub: createGatewayHarness is not implemented in this fork");
}

export function createSessionCapabilityFixture(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: createSessionCapabilityFixture is not implemented in this fork",
  );
}

export function createSessionCapabilityHarness(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: createSessionCapabilityHarness is not implemented in this fork",
  );
}

export function createSubscriptionHydrationHarness(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: createSubscriptionHydrationHarness is not implemented in this fork",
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
