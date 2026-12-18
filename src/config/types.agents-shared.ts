import type { z } from "zod";
import type { OsSandboxSettings } from "./types.sandbox.js";
import type { AgentRuntimePolicySchema } from "./zod-schema.agent-entry-base.js";
import type { AgentModelSchema, AgentToolModelSchema } from "./zod-schema.agent-model.js";
import type { AgentSandboxSchema } from "./zod-schema.agent-runtime.js";

export type AgentModelConfig = z.input<typeof AgentModelSchema>;

export type AgentToolModelConfig = z.input<typeof AgentToolModelSchema>;

export type AgentEmbeddedHarnessConfig = {
  /** Agent runtime id. Omitted uses "openclaw"; "auto" opts into plugin harness auto-selection. */
  runtime?: string;
};

export type AgentRuntimePolicyConfig = NonNullable<z.input<typeof AgentRuntimePolicySchema>>;

export type AgentSandboxConfig = NonNullable<z.output<typeof AgentSandboxSchema>> & {
  /** OS-level sandbox (Seatbelt on macOS) for host exec when Docker sandbox is off. */
  osSandbox?: OsSandboxSettings;
};
