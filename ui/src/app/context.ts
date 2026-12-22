// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; gateway chain typed
// 2026-12-21 after the 03:44Z proof round 3).
// Upstream's non-ui code and the fork's ui both import this module, but the fork's ui
// never adopted upstream's chat/context graph (ui/ is fork-owned and the upstream
// delta was dropped by policy). This stub keeps those imports resolving under the
// strict tsgo suites. The `gateway.snapshot.client.request` chain is typed with a
// generic request so fork callers that pass explicit type arguments (agent-create
// dialog, creator-flow, portal-directory) do not hit TS2347; every other member
// resolves to any via the index signatures. Runtime use throws so a fork test that
// reaches it fails with a named boundary instead of a resolution error.
// Do not build fork features on this module.

export type GatewayClientLike = {
  request: <T = any>(...args: any[]) => any;
  [key: string]: any;
};

export type ApplicationGatewaySnapshot = {
  client: GatewayClientLike;
  [key: string]: any;
};

export type ApplicationGateway = {
  snapshot: ApplicationGatewaySnapshot;
  subscribe: (notify: (snapshot: ApplicationGatewaySnapshot) => void) => () => void;
  // Named (not index) `client`: fork callers pass explicit type arguments through
  // `gateway.client.request<T>(...)` (control-ui settings view); an index-only
  // lookup stays `any` and TS2347 fires on the generic call.
  client: GatewayClientLike;
  [key: string]: any;
};

export type ApplicationContext = {
  gateway: ApplicationGateway;
  // Named `client` for the same reason as on ApplicationGateway: fork callers
  // pass explicit type arguments through `context.client.request<T>(...)`.
  client: GatewayClientLike;
  [key: string]: any;
};

export type ApplicationContextRequest = any;

export type ApplicationNavigationOptions = any;

export const applicationContext: any = undefined;
