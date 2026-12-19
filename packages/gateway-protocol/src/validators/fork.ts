import { lazyCompile as compile } from "../protocol-validator.js";
import * as S from "../schema-modules.js";
import type {
  ActivityListParams,
  ActivitySubscribeParams,
  ActivityUnsubscribeParams,
  VaultDeleteParams,
  VaultListParams,
  VaultSaveParams,
} from "../schema-modules.js";

export const validateActivityListParams = compile<ActivityListParams>(S.ActivityListParamsSchema);
export const validateActivitySubscribeParams = compile<ActivitySubscribeParams>(
  S.ActivitySubscribeParamsSchema,
);
export const validateActivityUnsubscribeParams = compile<ActivityUnsubscribeParams>(
  S.ActivityUnsubscribeParamsSchema,
);
export const validateVaultListParams = compile<VaultListParams>(S.VaultListParamsSchema);
export const validateVaultSaveParams = compile<VaultSaveParams>(S.VaultSaveParamsSchema);
export const validateVaultDeleteParams = compile<VaultDeleteParams>(S.VaultDeleteParamsSchema);
export const validateAgentsComposePromptParams = compile(S.AgentsComposePromptParamsSchema);
export const validateSessionsRecoverParams = compile(S.SessionsRecoverParamsSchema);
export const validateSessionsCompactionListParams = compile(S.SessionsCompactionListParamsSchema);
export const validateSessionsCompactionBranchParams = compile(
  S.SessionsCompactionBranchParamsSchema,
);
export const validateSessionsCompactionRestoreParams = compile(
  S.SessionsCompactionRestoreParamsSchema,
);
