export const AUTOMATIONS_TOOL_NAME = "automations";

export const isPersonalAutomationAction = (action: string, allowCreation: boolean) =>
  action === "list" ||
  action === "get" ||
  action === "update" ||
  action === "run" ||
  action === "runs" ||
  (allowCreation && (action === "plan" || action === "add"));

export const CRON_SCOPED_READ_ACTIONS: readonly string[] = ["list", "get", "runs"];

/**
 * "cron" is a permanently accepted alias for the scheduler tool in persisted
 * allow/deny config, old transcripts, and inbound calls (owner decision,
 * RFC 0026; same contract as bash -> exec). Not migration debt: no doctor
 * rewrite, no removal window.
 */
export const LEGACY_AUTOMATIONS_TOOL_NAMES = ["cron"] as const;

export function isAutomationsToolName(name: string): boolean {
  return (
    name === AUTOMATIONS_TOOL_NAME ||
    (LEGACY_AUTOMATIONS_TOOL_NAMES as readonly string[]).includes(name)
  );
}
