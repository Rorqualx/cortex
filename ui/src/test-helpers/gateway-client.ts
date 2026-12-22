// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; return typed 2026-12-21
// after the 03:44Z proof round 3).
// Upstream's non-ui code and the fork's ui both import this module, but the fork's ui
// never adopted upstream's gateway-client test graph (ui/ is fork-owned and the
// upstream delta was dropped by policy). This stub keeps those imports resolving
// under the strict tsgo suites. createTestGatewayClient returns a client whose
// `request` is generic so fork callers that pass explicit type arguments
// (chat-metadata runtime tests) do not hit TS2347; every other member resolves to
// any. Runtime use throws so a fork test that reaches it fails with a named boundary
// instead of a resolution error.
// Do not build fork features on this module.

import type { Mock } from "vitest";

export type GatewayRequestHandler = any;

export type TestGatewayClient = {
  request: <T = any>(...args: any[]) => any;
  [key: string]: any;
};

export function createGatewayRequestMock(..._args: any[]): Mock<(...args: any[]) => any> {
  throw new Error(
    "fork ui boundary stub: createGatewayRequestMock is not implemented in this fork",
  );
}

export function createTestGatewayClient(..._args: any[]): TestGatewayClient {
  throw new Error("fork ui boundary stub: createTestGatewayClient is not implemented in this fork");
}

export function missingReadScopeErrorFixture(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: missingReadScopeErrorFixture is not implemented in this fork",
  );
}
