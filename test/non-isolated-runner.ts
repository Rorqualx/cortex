import path from "node:path";
import { inspect } from "node:util";
import type {
  EvaluatedModuleNode as ViteEvaluatedModuleNode,
  EvaluatedModules as ViteEvaluatedModules,
} from "vite/module-runner";
import {
  TestRunner,
  type RunnerTask,
  type RunnerTestFile,
  type TestTryOptions,
  type VitestTestRunner,
  vi,
} from "vitest";
import type { SessionMcpRuntimeManager } from "../src/agents/agent-bundle-mcp-types.js";
import { resetAgentEventsForTest } from "../src/infra/agent-events.js";
import { loggingState } from "../src/logging/state.js";
import { clearNamedPluginRuntimeStoresForTest } from "../src/plugin-sdk/runtime-store-registry.js";
import {
  isGatewayWorkAdmissionClosed,
  markGatewayRestartDraining,
  resetGatewayWorkAdmission,
} from "../src/process/gateway-work-admission.js";
import { hasOpenClawAgentDatabaseAsyncResources } from "../src/state/openclaw-agent-db-resources.js";
import { clearJsdomViewportFocus } from "./jsdom-compat.mjs";
import {
  type CustomElementTracking,
  dropRepoOwnedCustomElements,
  trackCustomElementRegistry,
} from "./jsdom-custom-elements.ts";
import { repositoryTestApiPublications } from "./repository-test-api-publications.ts";
import { sqliteTestAgentResources } from "./sqlite-test-close-diagnostic.ts";
import {
  drainSqliteTestAgentOwner,
  drainSqliteTestSingletons,
  hasRetainedSqliteTestCustody,
  rememberSqliteTestAgentOwner,
  retainSqliteTestCustody,
  retireSqliteTestSingleton,
  settleSqliteTestAgentCloses,
  sqliteTestSingletonPublications,
} from "./sqlite-test-lifecycle.ts";

type EvaluatedModuleNode = ViteEvaluatedModuleNode & {
  mockedExports?: unknown;
};

type EvaluatedModules = {
  idToModuleMap: Map<string, EvaluatedModuleNode>;
  invalidateModule: ViteEvaluatedModules["invalidateModule"];
  [RETIRED_TEST_API_EXECUTIONS]?: WeakSet<ModuleExecution>;
};

type ModuleExecution = { external?: boolean };
type ModuleExecutionInfo = Map<string, ModuleExecution>;

type ModuleMocker = {
  reset?: () => void;
  resolveMocks: () => Promise<void>;
  registeringMocks: Promise<void> | undefined;
  constructor: { pendingIds: readonly unknown[] };
};

type TestRunnerInternals = {
  moduleRunner?: { mocker?: ModuleMocker };
  workerState: { evaluatedModules: unknown; moduleExecutionInfo: ModuleExecutionInfo };
};

const SHARED_TEST_SETUP = Symbol.for("openclaw.sharedTestSetup");
const RETIRED_TEST_API_EXECUTIONS = Symbol.for("openclaw.retiredTestApiExecutions");
const EMBEDDED_RUN_STATE = Symbol.for("openclaw.embeddedRunState");
const REPLY_RUN_REGISTRY = Symbol.for("openclaw.replyRunRegistry");
const DIAGNOSTIC_EVENTS_STATE = Symbol.for("openclaw.diagnosticEvents.state.v1");
const DIAGNOSTIC_EVENT_LISTENER_PRESENCE = Symbol.for(
  "openclaw.diagnosticEventListenerPresence.v1",
);
const SESSION_SUSPENSION_TEST_API = Symbol.for("openclaw.sessionSuspensionTestApi");
const SECRET_REDACTION_TEST_API = Symbol.for("openclaw.secretRedactionRegistryTestApi");
const SESSION_MCP_RUNTIME_MANAGER = Symbol.for("openclaw.sessionMcpRuntimeManager");
const RETAINED_MCP_MANAGERS = Symbol.for("openclaw.nonIsolatedRetainedMcpManagers");
const SUBAGENT_REGISTRY_TEST_API = Symbol.for("openclaw.subagentRegistryTestApi");
// Shared-worker scoped: the registry lives on the worker global, not in the module graph.
const CUSTOM_ELEMENT_TRACKING = Symbol.for("openclaw.nonIsolatedCustomElementTracking");
const nativeConsoleMethods = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
  debug: console.debug,
  trace: console.trace,
};
const baselineLoggingState = { ...loggingState };
const nativeTimerGlobals = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
  clearImmediate: globalThis.clearImmediate,
  Date: globalThis.Date,
};

function getSharedTestHome(): string | undefined {
  const globalState = globalThis as typeof globalThis & {
    [SHARED_TEST_SETUP]?: { tempHome?: string };
  };
  return globalState[SHARED_TEST_SETUP]?.tempHome ?? process.env.OPENCLAW_TEST_HOME;
}

function resetEvaluatedModules(
  modules: EvaluatedModules,
  executions: ModuleExecutionInfo,
  testFiles: string,
) {
  const skipPaths = [/\/vitest\/dist\//, /vitest-virtual-\w+\/dist/u, /@vitest\/dist/u];
  const retainedSqlite = hasRetainedSqliteTestCustody();
  const retiredExecutions = (modules[RETIRED_TEST_API_EXECUTIONS] ??= new WeakSet());

  modules.idToModuleMap.forEach((node, modulePath) => {
    if (skipPaths.some((pattern) => pattern.test(modulePath))) {
      return;
    }
    const mocked = modulePath.startsWith("mock:") || (node.meta && "mockedModule" in node.meta);
    if (
      !mocked &&
      /[\\/]node_modules[\\/](?:solid-js|@solidjs[\\/][^\\/]+)[\\/]/u.test(modulePath)
    ) {
      return;
    }
    const key = repositoryTestApiPublications.get(node.file);
    const sqliteKeys = sqliteTestSingletonPublications.get(node.file) ?? [];
    const executionId = node.id.startsWith("mock:") ? node.id.slice(5) : node.id;
    const execution = executions.get(executionId);
    if (
      (key || (sqliteKeys.length > 0 && !retainedSqlite)) &&
      execution &&
      !execution.external &&
      !retiredExecutions.has(execution)
    ) {
      retiredExecutions.add(execution);
      const publication =
        key === undefined ? undefined : Object.getOwnPropertyDescriptor(globalThis, key);
      if (key && publication?.configurable && "value" in publication) {
        Reflect.deleteProperty(globalThis, key);
      }
      if (!retainedSqlite) {
        for (const sqliteKey of sqliteKeys) {
          retireSqliteTestSingleton(sqliteKey, testFiles);
        }
      }
    }
    if (mocked) {
      modules.invalidateModule(node);
      node.mockedExports = undefined;
    } else {
      node.promise = undefined;
      node.exports = undefined;
      node.evaluated = false;
    }
    node.importers.clear();
  });
}

function restoreSharedTestHomeAfterEnvUnstub(testHomeRaw: string | undefined): void {
  const testHome = testHomeRaw?.trim();
  if (!testHome) {
    return;
  }

  process.env.HOME = testHome;
  process.env.USERPROFILE = testHome;
  process.env.OPENCLAW_TEST_HOME = testHome;
  delete process.env.OPENCLAW_CONFIG_PATH;
  delete process.env.OPENCLAW_STATE_DIR;
  delete process.env.OPENCLAW_AGENT_DIR;
  delete process.env.PI_CODING_AGENT_DIR;
  process.env.XDG_CONFIG_HOME = path.join(testHome, ".config");
  process.env.XDG_DATA_HOME = path.join(testHome, ".local", "share");
  process.env.XDG_STATE_HOME = path.join(testHome, ".local", "state");
  process.env.XDG_CACHE_HOME = path.join(testHome, ".cache");
}

function customElementTrackingStore(): Record<PropertyKey, unknown> & {
  customElements?: CustomElementRegistry;
  [CUSTOM_ELEMENT_TRACKING]?: CustomElementTracking;
} {
  return globalThis;
}

function installCustomElementTracking(): void {
  const globalStore = customElementTrackingStore();
  const registry = globalStore.customElements;
  if (!registry || globalStore[CUSTOM_ELEMENT_TRACKING]?.registry === registry) {
    return;
  }
  globalStore[CUSTOM_ELEMENT_TRACKING] = trackCustomElementRegistry(registry);
}

function dropTrackedRepoOwnedCustomElements(): void {
  const tracking = customElementTrackingStore()[CUSTOM_ELEMENT_TRACKING];
  if (tracking) {
    dropRepoOwnedCustomElements(tracking);
  }
}

function resetSharedDocumentBody(): void {
  const body = (globalThis as { document?: Document }).document?.body;
  if (!body) {
    return;
  }
  body.replaceChildren();
  for (const attribute of body.getAttributeNames()) {
    body.removeAttribute(attribute);
  }
  body.tabIndex = -1;
  body.focus();
  body.blur();
  body.removeAttribute("tabindex");
  clearJsdomViewportFocus(body.ownerDocument);
}

function restoreRealTimers(): void {
  if (vi.isFakeTimers()) {
    vi.useRealTimers();
  }
}

function restoreNativeTimerGlobals(): void {
  Object.assign(globalThis, nativeTimerGlobals);
}

function restoreConsoleRoutingState(): void {
  Object.assign(console, nativeConsoleMethods);
  const { streamErrorHandlersInstalled } = loggingState;
  Object.assign(loggingState, baselineLoggingState, { streamErrorHandlersInstalled });
}

type CleanupAction = () => void;

type EmbeddedRunHandle = {
  abort?: () => void;
  cancel?: (reason?: "user_abort" | "restart" | "superseded") => void;
};

type EmbeddedRunWaiter = {
  timer?: NodeJS.Timeout;
  resolve?: (ended: boolean) => void;
};

type EmbeddedRunStateForTest = {
  activeRuns?: Map<unknown, EmbeddedRunHandle>;
  snapshots?: Map<unknown, unknown>;
  sessionIdsByKey?: Map<unknown, unknown>;
  sessionIdsByFile?: Map<unknown, unknown>;
  abandonedRunsBySessionId?: Map<unknown, unknown>;
  abandonedRunSessionIdsByKey?: Map<unknown, unknown>;
  abandonedRunSessionIdsByFile?: Map<unknown, unknown>;
  waiters?: Map<unknown, Set<EmbeddedRunWaiter>>;
  modelSwitchRequests?: Map<unknown, unknown>;
};

type ReplyRunWaiter = (ended: boolean) => void;

type ReplyRunOperation = {
  abortForRestart?: () => void;
};

type ReplyRunStateForTest = {
  activeRunsByKey?: Map<unknown, ReplyRunOperation>;
  activeKeysBySessionId?: Map<unknown, unknown>;
  waitKeysBySessionId?: Map<unknown, unknown>;
  waitersByKey?: Map<unknown, Set<ReplyRunWaiter>>;
};

type DiagnosticEventsStateForTest = {
  listeners?: Set<unknown>;
  trustedListeners?: Set<unknown>;
  toolExecutionListeners?: Set<unknown>;
  asyncQueue?: unknown[];
};

type SessionSuspensionTestApi = {
  resetSessionSuspensionStateForTest?: () => void;
};

type SecretRedactionTestApi = {
  resetSecretRedactionRegistryForTest?: () => void;
};

function runCleanupActions(actions: CleanupAction[]): unknown {
  let firstError: unknown;
  for (const action of actions) {
    try {
      action();
    } catch (error) {
      firstError ??= error;
    }
  }
  return firstError;
}

function resetOpenClawGlobalRunState(): void {
  const cleanupActions: CleanupAction[] = [];
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  const embeddedRunState = globalStore[EMBEDDED_RUN_STATE] as EmbeddedRunStateForTest | undefined;
  for (const handle of embeddedRunState?.activeRuns?.values() ?? []) {
    cleanupActions.push(() => {
      if (handle.cancel) {
        handle.cancel("restart");
        return;
      }
      handle.abort?.();
    });
  }
  for (const waiters of embeddedRunState?.waiters?.values() ?? []) {
    for (const waiter of waiters) {
      cleanupActions.push(() => {
        if (waiter.timer) {
          clearTimeout(waiter.timer);
        }
        waiter.resolve?.(true);
      });
    }
  }

  const replyRunState = globalStore[REPLY_RUN_REGISTRY] as ReplyRunStateForTest | undefined;
  for (const operation of replyRunState?.activeRunsByKey?.values() ?? []) {
    cleanupActions.push(() => {
      operation.abortForRestart?.();
    });
  }
  for (const waiters of replyRunState?.waitersByKey?.values() ?? []) {
    for (const waiter of waiters) {
      cleanupActions.push(() => {
        waiter(false);
      });
    }
  }

  const cleanupError = runCleanupActions(cleanupActions);
  if (cleanupError) {
    // oxlint-disable-next-line typescript/only-throw-error -- cleanup hooks may throw their original non-Error value; preserve that test-runner behavior.
    throw cleanupError;
  }

  embeddedRunState?.activeRuns?.clear();
  embeddedRunState?.snapshots?.clear();
  embeddedRunState?.sessionIdsByKey?.clear();
  embeddedRunState?.sessionIdsByFile?.clear();
  embeddedRunState?.abandonedRunsBySessionId?.clear();
  embeddedRunState?.abandonedRunSessionIdsByKey?.clear();
  embeddedRunState?.abandonedRunSessionIdsByFile?.clear();
  embeddedRunState?.waiters?.clear();
  embeddedRunState?.modelSwitchRequests?.clear();

  replyRunState?.activeRunsByKey?.clear();
  replyRunState?.activeKeysBySessionId?.clear();
  replyRunState?.waitKeysBySessionId?.clear();
  replyRunState?.waitersByKey?.clear();
}

function resetOpenClawGlobalDiagnosticState(): void {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  const state = globalStore[DIAGNOSTIC_EVENTS_STATE] as DiagnosticEventsStateForTest | undefined;
  state?.listeners?.clear();
  state?.trustedListeners?.clear();
  state?.toolExecutionListeners?.clear();
  state?.asyncQueue?.splice(0);
  Reflect.deleteProperty(globalStore, DIAGNOSTIC_EVENTS_STATE);
  const presence = globalStore[DIAGNOSTIC_EVENT_LISTENER_PRESENCE] as
    | { internalCount?: number; trustedCount?: number }
    | undefined;
  if (presence) {
    presence.internalCount = 0;
    presence.trustedCount = 0;
  }
}

function resetOpenClawSessionSuspensionState(): void {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  const api = globalStore[SESSION_SUSPENSION_TEST_API] as SessionSuspensionTestApi | undefined;
  api?.resetSessionSuspensionStateForTest?.();
}

function resetOpenClawSecretRedactionState(): void {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  const api = globalStore[SECRET_REDACTION_TEST_API] as SecretRedactionTestApi | undefined;
  api?.resetSecretRedactionRegistryForTest?.();
}

async function retireSessionMcpRuntimeManager(): Promise<void> {
  const globalStore = globalThis as Record<PropertyKey, unknown>;
  const manager = globalStore[SESSION_MCP_RUNTIME_MANAGER] as SessionMcpRuntimeManager | undefined;
  const retained = globalStore[RETAINED_MCP_MANAGERS] as Set<SessionMcpRuntimeManager> | undefined;
  if (!manager || retained?.has(manager)) {
    return;
  }
  try {
    const { createAgentCleanupScope } = await vi.importActual<
      typeof import("../src/agents/run-cleanup-timeout.js")
    >("../src/agents/run-cleanup-timeout.js");
    const scope = createAgentCleanupScope();
    await scope.run(() => {
      const dispose = manager.disposeAll;
      if (vi.isMockFunction(dispose)) {
        throw new Error("MCP test teardown cannot use a mocked disposer");
      }
      return dispose.call(manager);
    });
    if (scope.outcome !== "closed") {
      throw new Error("MCP test teardown could not confirm cleanup");
    }
  } catch (error) {
    const owners =
      (globalStore[RETAINED_MCP_MANAGERS] as Set<SessionMcpRuntimeManager> | undefined) ??
      new Set();
    owners.add(manager);
    globalStore[RETAINED_MCP_MANAGERS] = owners;
    throw error;
  }
  if (globalStore[SESSION_MCP_RUNTIME_MANAGER] === manager) {
    Reflect.deleteProperty(globalStore, SESSION_MCP_RUNTIME_MANAGER);
  }
}

async function drainMockerResolveMocks(mocker: ModuleMocker | undefined): Promise<void> {
  if (!mocker) {
    return;
  }
  const failures: unknown[] = [];
  do {
    try {
      await mocker.resolveMocks();
    } catch (error) {
      failures.push(error);
    }
  } while (mocker.registeringMocks || mocker.constructor.pendingIds.length);
  if (failures.length) {
    throw new AggregateError(failures, "Mock resolution failed during file cleanup");
  }
}

export default class OpenClawNonIsolatedRunner extends TestRunner {
  declare onTaskUpdate: VitestTestRunner["onTaskUpdate"];
  private reportSqliteCloseWait = false;

  override onCollectStart(file: RunnerTestFile) {
    super.onCollectStart(file);
    if (!this.config.isolate) {
      installCustomElementTracking();
    }
    restoreRealTimers();
    restoreNativeTimerGlobals();
    restoreSharedTestHomeAfterEnvUnstub(getSharedTestHome());
  }

  override async onBeforeRunTask(test: RunnerTask) {
    restoreRealTimers();
    restoreNativeTimerGlobals();
    const previous = this.reportSqliteCloseWait;
    this.reportSqliteCloseWait = test.meta.reportSqliteCloseWait === true;
    await settleSqliteTestAgentCloses(
      previous || this.reportSqliteCloseWait ? "before-test" : undefined,
    );
    await super.onBeforeRunTask(test);
    this.rememberSqliteAgentOwner();
  }

  onTaskFinished() {
    this.rememberSqliteAgentOwner();
  }

  private rememberSqliteAgentOwner() {
    if (this.config.isolate) {
      return;
    }
    const internals = this as unknown as TestRunnerInternals;
    rememberSqliteTestAgentOwner(
      (internals.workerState.evaluatedModules as EvaluatedModules).idToModuleMap.values(),
      internals.workerState.moduleExecutionInfo,
    );
  }

  // oxlint-disable-next-line typescript/no-misused-promises -- Vitest awaits this hook; its concrete TestRunner declaration narrows the return to void.
  override async onBeforeTryTask(test: RunnerTask, options: TestTryOptions) {
    restoreRealTimers();
    restoreNativeTimerGlobals();
    await settleSqliteTestAgentCloses(this.reportSqliteCloseWait ? "before-attempt" : undefined);
    super.onBeforeTryTask(test, options);
  }

  // oxlint-disable-next-line typescript/no-misused-promises -- Vitest awaits this hook; its concrete TestRunner declaration narrows the return to void.
  override async onAfterRunFiles(files: RunnerTestFile[]) {
    const testFiles = files
      .map((file) => path.relative(this.config.root, file.filepath))
      .join(", ");
    const internals = this as unknown as TestRunnerInternals;
    const failed = new Set<RunnerTestFile>();
    const recordFailure = (phase: string, error: unknown) => {
      const detail = inspect(error, { depth: null, customInspect: false, colors: false });
      for (const file of files) {
        const message = `${path.relative(this.config.root, file.filepath)}: ${phase} failed\n${detail}`;
        file.result ??= { state: "fail" };
        file.result.state = "fail";
        (file.result.errors ??= []).push({
          name: "TestTeardownError",
          message,
          stack: `TestTeardownError: ${message}`,
        });
        failed.add(file);
      }
    };
    const clean = (phase: string, run: () => void) => {
      try {
        run();
        return true;
      } catch (error) {
        recordFailure(phase, error);
        return false;
      }
    };
    const drain = async (phase: string, run: () => Promise<void>) => {
      try {
        await run();
        return true;
      } catch (error) {
        recordFailure(phase, error);
        return false;
      }
    };
    const publishFailures = () =>
      this.onTaskUpdate?.(
        [...failed].map((file) => [file.id, file.result, file.meta]),
        [],
      );
    clean("Vitest file completion", () => super.onAfterRunFiles(files));
    // Fork: the fork-owned Control UI is Lit; there are no Solid roots to dispose.
    await drain("mock resolution", () => drainMockerResolveMocks(internals.moduleRunner?.mocker));
    if (!this.config.isolate) {
      await drain("dynamic imports", () => vi.dynamicImportSettled());
    }
    await settleSqliteTestAgentCloses(this.reportSqliteCloseWait ? "after-file" : undefined);
    this.reportSqliteCloseWait = false;
    const testHome = getSharedTestHome();
    for (const [phase, run] of [
      ["mock restoration", () => vi.restoreAllMocks()],
      ["real timers", restoreRealTimers],
      ["native timers", restoreNativeTimerGlobals],
      ["console routing", restoreConsoleRoutingState],
      ["global stubs", () => vi.unstubAllGlobals()],
      ["environment stubs", () => vi.unstubAllEnvs()],
      ["test home", () => restoreSharedTestHomeAfterEnvUnstub(testHome)],
      ["mock history", () => vi.clearAllMocks()],
    ] as const) {
      clean(phase, run);
    }
    clean("Gateway drain admission", () => {
      if (isGatewayWorkAdmissionClosed()) {
        markGatewayRestartDraining();
      }
    });
    if (!clean("run state", resetOpenClawGlobalRunState)) {
      // Failed cancellation retains the run's runtime, storage and module generation.
      retainSqliteTestCustody();
      await publishFailures();
      return;
    }
    if (
      !this.config.isolate &&
      !(await drain("MCP runtime custody", retireSessionMcpRuntimeManager))
    ) {
      retainSqliteTestCustody();
    }

    for (const [phase, run] of [
      ["agent events", resetAgentEventsForTest],
      ["diagnostic state", resetOpenClawGlobalDiagnosticState],
      ["session suspension", resetOpenClawSessionSuspensionState],
    ] as const) {
      clean(phase, run);
    }
    if (
      !(await drain("subagent registry", async () => {
        const api = (globalThis as Record<PropertyKey, unknown>)[SUBAGENT_REGISTRY_TEST_API] as
          | { resetSubagentRegistryForTests(options: { persist: false }): void | Promise<void> }
          | undefined;
        await api?.resetSubagentRegistryForTests({ persist: false });
      }))
    ) {
      retainSqliteTestCustody();
    }
    if (!hasRetainedSqliteTestCustody()) {
      const drained = await drain("agent database custody", async () => {
        const resources = sqliteTestAgentResources();
        if (resources && (resources.active.size > 0 || resources.closing.size > 0)) {
          const { closeOpenClawAgentDatabasesAsync } = await vi.importActual<
            typeof import("../src/state/openclaw-agent-db-lifecycle.js")
          >("../src/state/openclaw-agent-db-lifecycle.js");
          await closeOpenClawAgentDatabasesAsync();
        } else if (!this.config.isolate) {
          await drainSqliteTestAgentOwner(
            (internals.workerState.evaluatedModules as EvaluatedModules).idToModuleMap.values(),
            internals.workerState.moduleExecutionInfo,
            testFiles,
          );
        }
      });
      if (!drained) {
        retainSqliteTestCustody();
      }
    }
    if (!(await drain("singleton lifecycle", () => drainSqliteTestSingletons(recordFailure)))) {
      retainSqliteTestCustody();
    }
    clean("secret redaction", resetOpenClawSecretRedactionState);
    if (!this.config.isolate) {
      for (const [phase, run] of [
        ["plugin runtimes", clearNamedPluginRuntimeStoresForTest],
        ["custom elements", dropTrackedRepoOwnedCustomElements],
        ["document body", resetSharedDocumentBody],
        ["Gateway admission", resetGatewayWorkAdmission],
        ["module mocks", () => internals.moduleRunner?.mocker?.reset?.()],
        [
          "evaluated modules",
          () =>
            resetEvaluatedModules(
              internals.workerState.evaluatedModules as EvaluatedModules,
              internals.workerState.moduleExecutionInfo,
              testFiles,
            ),
        ],
      ] as const) {
        clean(phase, run);
      }
    }
    if (failed.size) {
      await publishFailures();
    }
  }
}
