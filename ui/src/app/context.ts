// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; reverted to any-typed
// aliases 2026-12-22 after the 21:33Z full-lane diff measured the typed surface as
// net-new-heavy). Upstream's non-ui code and the fork's ui both import this module,
// but the fork's ui never adopted upstream's chat/context graph (ui/ is fork-owned
// and the upstream delta was dropped by policy). At baseline this module was
// UNRESOLVED for the fork, so its 200+ fork importers were written against any
// semantics: any typed shape here re-types previously-any values and surfaces
// TS2740/TS2352/TS18048/TS2322/TS2345 cascades the base error set never contained
// (rounds 2-3 tried a typed surface; the full 29-shard lane diff measured 26
// net-new lines from it). The only positions that genuinely need typing are the
// explicit-generic request calls (agent-create-dialog, portal-directory,
// control-ui-settings-view); those are typed per-site at their call sites. The
// value export stays undefined so runtime use fails fast. Do not build fork
// features on this module.

export type GatewayClientLike = any;

export type ApplicationGatewaySnapshot = any;

export type ApplicationGateway = any;

export type ApplicationContext = any;

export type ApplicationContextRequest = any;

export type ApplicationNavigationOptions = any;

export const applicationContext: any = undefined;
