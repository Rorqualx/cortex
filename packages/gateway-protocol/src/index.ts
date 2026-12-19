export * from "./error-details.js";
export {
  validateDiagnosticsCpuProfileParams,
  type DiagnosticsCpuProfileParams,
} from "./schema/diagnostics.js";
export * from "./node-permissions.js";
export * from "./github-publication-api.js";
export * from "./session-agent-status.js";
export * from "./session-row-deltas.js";
export type {
  ModelCatalogScope,
  ModelCatalogTarget,
  ModelsSnapshotEvent,
  NegotiatedModelsSnapshotEvent,
} from "./model-catalog-publication.js";
export * from "./terminal-validators.js";
export {
  validateApprovalGetResult,
  validateApprovalHistoryResult,
  validateApprovalResolveResult,
} from "./approval-result-validators.js";
export { formatValidationErrors, type ValidationError } from "./validation-errors.js";
export type { ProtocolValidator } from "./protocol-validator.js";
export * from "./schema/worker-inference.js";
export * from "./schema/worker-gateway-tool.js";
export * from "./schema/worker-computer.js";
export * from "./schema/computer.js";
export * from "./schema/skill-library.js";
export * from "./schema/plugin-credentials.js";
export * from "./schema/web-search.js";
export * from "./schema/plugin-skills.js";
export * from "./schema/ui-command.js";
export * from "./schema/themes.js";
export * from "./theme.js";
export { TALK_VOICE_CHANGE_TIMEOUT_MS } from "./schema/talk-voice.js";
export * from "./schema/board.js";
export * from "./schema/canvas.js";
export * from "./schema/progress-card.js";
export * from "./schema/transcripts.js";
export {
  SessionCreatedActorSchema,
  SessionEntryArchiveReasonSchema,
  SessionPermissionModeSchema,
  SessionOwnerSchema,
  SessionToolOverridesSchema,
  type SessionCreatedActor,
  type SessionEntryArchiveReason,
  type SessionOwner,
  type SessionPermissionMode,
  type SessionRow,
  type SessionRunStatus,
  type SessionToolOverrides,
} from "./schema/sessions-row.js";
export * from "./schema/session-classification.js";
export * from "./schema/native-subagents.js";
export * from "./schema/session-participant.js";
export {
  SessionOwnerSessionCountSchema,
  type SessionOwnerSessionCount,
} from "./schema/sessions-list.js";
export * from "./schema/sessions-suggestions.js";
export * from "./schema/sessions-reactions.js";
export * from "./schema/sessions-activity-summary.js";
export * from "./schema/sessions-delete.js";
export * from "./schema/sessions-goal.js";
export {
  SESSIONS_FILES_ASSETS_MAX_REFS,
  SESSIONS_FILES_ASSET_MAX_BYTES,
  SESSIONS_FILES_ASSETS_MAX_TOTAL_BYTES,
} from "./schema/sessions.js";
export * from "./schema/sessions-provider-review.js";
export {
  SESSION_CREATE_IDEMPOTENCY_RETENTION_MS,
  SESSION_CREATE_RETRY_WINDOW_MS,
} from "./schema/sessions-create.js";
export * from "./schema/projects.js";
export * from "./migration-api.js";
export * from "./schema/storage.js";
export * from "./schema/backup.js";
export * from "./restart-unavailable.js";
export type * from "./public-session-catalog.js";
export * from "./validator-registry.js";
export { validatePresenceQueryParams } from "./validator-registry.js";
export type {
  SecretStoreEntry,
  SecretsStoreAllowedHostsParams,
  SecretsStoreDeleteParams,
  SecretsStoreListResult,
  SecretsStoreMutationResult,
  SecretsStoreSetParams,
} from "./schema/secrets.js";
export * from "./schema/portals.js";
export * from "./public-schema.js";
export {
  MIN_CLIENT_PROTOCOL_VERSION,
  MIN_NODE_PROTOCOL_VERSION,
  MIN_PROBE_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
} from "./version.js";
export type * from "./schema-types.js";
export type { GatewayCoreRequestParams } from "./core-request-params.js";
export type { SessionsPatchResult } from "./sessions-patch-result.js";

export * from "./schema/session-processes.js";
export type {
  DoctorMemoryStatusPayload,
  DoctorMemoryEmbeddingRuntimePayload,
  DoctorMemoryDreamingConfig,
  DoctorMemoryDreamingPayload,
} from "./doctor-memory.js";

// --- fork validators restored (sandbox r131) ---
export { validateWorktreesSessionOwnersParams, validateWorktreesRecoverFileParams } from "./validators/workspaces.js";
export { validateExecApprovalsNativeCommitParams, validateUiCommandReportParams } from "./validators/operations.js";
export { validateModelsAuthProfileRenameParams } from "./validators/agents.js";

// --- fork validators wired (sandbox r132) ---
export { validateAgentParams, validateAgentIdentityParams, validateAgentWaitParams, validateAgentsListParams, validateAgentsCreateParams, validateAgentsUpdateParams, validateAgentsAvatarGenerateParams, validateAgentsAvatarGenerateResult, validateAgentsDeleteParams, validateAgentsFilesListParams, validateAgentsFilesGetParams, validateAgentsFilesSetParams, validateAgentsWorkspaceListParams, validateAgentsWorkspaceGetParams, validateModelsAuthSetApiKeyParams, validateModelsAuthSetApiKeyResult, validateModelsAuthLogoutParams, validateModelsAuthOrderSetParams, validateModelsAuthRefreshParams, validateModelsAuthStatusParams, validateModelsListParams, validateSkillsStatusParams, validateToolsCatalogParams, validateToolsGitHubStatusParams, validateToolsGitHubStatusResult, validateToolsGitHubConfigureParams, validateToolsGitHubAuthorizeStartParams, validateToolsGitHubAuthorizeStartResult, validateToolsGitHubAuthorizePollParams, validateToolsGitHubAuthorizePollResult, validateToolsGitHubAuthorizeCancelParams, validateToolsGitHubAuthorizeCancelResult, validateToolsEffectiveParams, validateToolsInvokeParams, validateSkillsBinsParams, validateSkillsInstallParams, validateSkillsUploadBeginParams, validateSkillsUploadChunkParams, validateSkillsUploadCommitParams, validateSkillsUpdateParams, validateSkillsCategoriesParams, validateSkillsSearchParams, validateSkillsDetailParams, validateSkillsWorkshopListParams, validateSkillsWorkshopChangesParams, validateSkillsWorkshopReadParams, validateSkillsWorkshopArchiveParams, validateSkillsWorkshopRestoreParams, validateSkillsWorkshopUndoParams, validateSkillsSecurityVerdictsParams, validateSkillsSkillCardParams, validateSkillsFileGetParams, validateModelsProbeParams, validateToolUsageStatusParams, validateToolUsageImportParams, validateToolUsageResetParams } from "./validators/agents.js";
export { validateConversationListParams, validateConversationSendParams, validateConversationTurnCancelParams, validateConversationTurnParams, validateUsersListParams, validateUsersMentionableParams, validateUsersMentionableResult, validateMentionsListParams, validateMentionsDismissParams, validateMentionsListResult, validateMentionsChangedEvent, validateMentionsFailedEvent, validateUsersBackgroundGetParams, validateUsersBackgroundUploadParams, validateUsersBackgroundRemoveParams, validateUsersPrefsGetParams, validateUsersPrefsSetParams, validateUsersPersonalFileGetParams, validateUsersPersonalFileSetParams, validateUsersSelfParams, validateUsersGitHubStatusParams, validateUsersGitHubAuthorizeStartParams, validateUsersGitHubAuthorizePollParams, validateUsersGitHubAuthorizeCancelParams, validateUsersGitHubDisconnectParams, validateUsersSelfResult, validateUsersLinkEmailParams, validateUsersLinkEmailResult, validateUsersMergeParams, validateUsersMergeResult, validateUsersLinkChannelIdentityParams, validateUsersLinkChannelIdentityResult, validateUsersUnlinkChannelIdentityParams, validateUsersUnlinkChannelIdentityResult, validateUsersListChannelIdentitiesParams, validateUsersListChannelIdentitiesResult, validateUsersSetDisplayNameParams, validateUsersSetDisplayNameResult, validateUsersSetRoleParams, validateUsersSetRoleResult, validateUsersSetAvatarParams, validateUsersSetAvatarResult, validateUsersListAuthLinksParams, validateUsersListModelAccountsParams, validateUsersSelectModelAccountParams, validateUsersAuthConnectCatalogParams, validateUsersAuthConnectStartParams, validateUsersAuthConnectAnswerParams, validateUsersAuthConnectStatusParams, validateUsersAuthConnectCancelParams, validateUsersLinkAuthProfileParams, validateUsersUnlinkAuthProfileParams, validateChatHistoryParams, validateChatStartupParams, validateChatMetadataParams, validateChatMessageGetParams, validateChatToolTitlesParams, validateChatPendingInputsOwnParams, validateChatPendingInputsDismissParams, validateChatSteerNowParams, validateChatPredictParams, validateChatSendParams, validateChatAbortParams, validateChatInjectParams, validateTranscriptsListParams, validateTranscriptsSummarizeParams, validateTranscriptsGetParams, validateTranscriptsExportParams, validateTranscriptsStatusParams } from "./validators/conversations.js";
export { validateMessageActionParams, validateSendParams, validatePollParams, validateWebPushVapidPublicKeyParams, validateWebPushSubscribeParams, validateWebPushUnsubscribeParams, validateWebPushTestParams, validateWebPushPreferencesGetParams, validateWebPushPreferencesSetParams, validateTalkModeParams, validateTalkCatalogParams, validateTalkVoiceGetParams, validateTalkVoiceSetParams, validateTalkVoiceCompleteParams, validateTalkVoiceChangeEvent, validateTalkConfigParams, validateTalkConfigResult, validateTalkClientCreateParams, validateTalkClientCreateResult, validateTalkClientCloseParams, validateTalkClientMutationResult, validateTalkClientToolCallParams, validateTalkClientToolCallResult, validateTalkClientTranscriptParams, validateTalkClientSayParams, validateTalkClientSteerParams, validateTalkDictationRecoveryParams, validateTalkSessionCreateParams, validateTalkSessionAppendAudioParams, validateTalkSessionAcknowledgeMarkParams, validateTalkSessionCancelOutputParams, validateTalkSessionCancelOutputResult, validateTalkSessionSteerParams, validateTalkSessionSubmitToolResultParams, validateTalkSessionCloseParams, validateTalkSpeakParams, validateChannelsStatusParams, validateChannelsPairingListParams, validateChannelsPairingApproveParams, validateChannelsPairingDismissParams, validateChannelsStartParams, validateChannelsStopParams, validateChannelsLogoutParams, validatePluginApprovalRequestParams, validatePluginApprovalResolveParams, validatePluginsListParams, validatePluginsInspectParams, validatePluginsRefreshParams, validatePluginsReloadParams, validatePluginsSearchParams, validatePluginsCatalogBrowseParams, validatePluginsCatalogCategoriesParams, validatePluginsCatalogGetParams, validatePluginsInstallParams, validatePluginsSetEnabledParams, validatePluginsUninstallParams, validatePluginsUiDescriptorsParams, validatePluginsUiDescriptorsResult, validatePluginsControlUiListParams, validatePluginsControlUiReloadParams, validatePluginsControlUiReportParams, validatePluginsControlUiStatusParams, validatePluginsSessionActionParams, validatePluginsSessionActionResult, validateWebLoginStartParams, validateWebLoginWaitParams } from "./validators/integrations.js";
export { validateCommandsListParams, validateBackupStatusParams, validateBackupRecordOutcomeParams, validateStorageLocationsListParams, validateStorageLocationsProbeParams, validateComputerStatusParams, validateComputerInvokeParams, validateAuditActivityListParams, validateAuditRunInspectParams, validateAuditListParams, validateWakeParams, validateProgressCardGetParams, validateProgressCardPutParams, validateProgressCardRefreshParams, validateArtifactsListParams, validateArtifactsGetParams, validateArtifactsDownloadParams, validateEnvironmentsCreateParams, validateEnvironmentsSessionCreateParams, validateEnvironmentsSessionStatusParams, validateEnvironmentsSessionDestroyParams, validateEnvironmentsSessionExecParams, validateEnvironmentsPrepareParams, validateEnvironmentsPrepareResult, validateEnvironmentsDestroyParams, validateEnvironmentsListParams, validateEnvironmentsAdoptSuggestedProfileParams, validateEnvironmentsStatusParams, validatePortalListParams, validatePortalOpenParams, validatePortalCloseParams, validateDesktopObserveParams, validateDesktopObserveResult, validateDesktopLaunchParams, validateDesktopReleaseParams, validateDesktopReleaseResult, validateSystemInfoParams, validateSystemInfoResult, validatePresenceQueryResult, validatePushTestParams, validateSecretsResolveParams, validateSecretsResolveResult, validateSecretsStoreListParams, validateSecretsStoreListResult, validateSecretsStoreSetParams, validateSecretsStoreDeleteParams, validateSecretsStoreImportParams, validateSecretsStoreAllowedHostsParams, validateSecretsStoreMutationResult, validateTaskSuggestionsListParams, validateTaskSuggestionsCreateParams, validateTaskSuggestionsAcceptParams, validateTaskSuggestionsDismissParams, validateConfigGetParams, validateConfigSetParams, validateConfigApplyParams, validateConfigPatchParams, validateConfigSchemaParams, validateConfigSchemaLookupParams, validateConfigSchemaLookupResult, validateSystemAgentChatParams, validateSystemAgentChatHistoryParams, validateSystemChangesListParams, validateSystemAgentSetupAutoParams, validateSystemAgentSetupDetectParams, validateSystemAgentSetupVerifyParams, validateSystemAgentSetupActivateParams, validateSystemAgentSetupActivateStartParams, validateSystemAgentSetupAuthStartParams, validateSystemAgentSetupRuntimeStartParams, validateWizardStartParams, validateMcpAuthLoginParams, validateMcpAuthLogoutParams, validateMcpAuthStatusParams, validateWizardNextParams, validateWizardCancelParams, validateWizardStatusParams, validateTtsSpeakParams, validateHooksStatusParams, validateCronListParams, validateCronStatusParams, validateCronAcknowledgeFailureParams, validateCronGetParams, validateCronAddParams, validateCronUpdateParams, validateCronRemoveParams, validateCronRunParams, validateCronBindParams, validateCronRunsParams, validateCronHistoryParams, validateCronScratchGetParams, validateCronScratchSetParams, validateScopeUpgradeRequest, validateScopeUpgradeWait, validateApprovalGetParams, validateApprovalHistoryParams, validateApprovalResolveParams, validateExecApprovalsGetParams, validateExecApprovalsSetParams, validateExecApprovalsNativeRequest, validateExecApprovalGetParams, validateExecApprovalRequestParams, validateExecApprovalResolveParams, validateExecApprovalGrantsListParams, validateExecApprovalGrantsRevokeParams, validateQuestionRequestParams, validateQuestionWaitAnswerParams, validateQuestionResolveParams, validateQuestionGetParams, validateQuestionListParams, validateCapabilityConsentErrorDetails, validateLogsTailParams, validateUpdateStatusParams, validateUpdateStatusResult, validateUpdateHoldParams, validateUpdateHoldResult, validateUpdateRunParams, validateUpdateRunRecord, validateUpdateRunResult, validateUpdateRecoveryCleanupParams, validateUpdateRunsGetParams, validateUpdateRunsGetResult, validateUpdateRunsListParams, validateUpdateRunsListResult, validateUpdateRunChangedEvent, validateUpdateReportParams, validateUpdateReportResult, validateUiCommandParams, validateThemesListParams, validateThemesGetParams, validateThemesSetParams, validateThemesImportParams, validateCatalogBrowseParams, validateCatalogSearchKeywordsParams } from "./validators/operations.js";
export { validateSessionPortalListParams, validateSessionPortalOpenParams, validateSessionPortalCloseParams, validateSessionsListParams, validateSessionsSubscribeParams, validateSessionCatalogShareRoute, validateSessionsCatalogListParams, validateSessionsCatalogRouteParams, validateSessionsCatalogReadParams, validateSessionsCatalogContinueParams, validateSessionsCatalogImportParams, validateSessionsCatalogArchiveParams, validateSessionsCatalogStartTerminalParams, validateSessionsSearchParams, validateSessionsCleanupParams, validateSessionsStorageParams, validateSessionsPreviewParams, validateSessionsDescribeParams, validateSessionsResolveParams, validateSessionsFilesListParams, validateSessionsFilesGetParams, validateSessionsFilesDownloadParams, validateSessionsFilesAssetsParams, validateSessionsFilesSetParams, validateSessionsFilesRevealParams, validateSessionsDiffParams, validateSessionsCompanionAskParams, validateSessionsCompanionStateParams, validateSessionsCompanionResetParams, validateSessionsActivitySummaryEnsureParams, validateSessionsObserverVisibilityParams, validateSessionVisibilitySetParams, validateSessionPublicShareSetParams, validateSessionMembersListParams, validateSessionMemberAddParams, validateSessionMemberSetAccessParams, validateSessionMemberRemoveParams, validateSessionSuggestionsAddParams, validateSessionSuggestionsListParams, validateSessionSuggestionsResolveParams, validateSessionTypingParams, validateSessionReactionsSetParams, validateSessionReactionsListParams, validateSessionReactionEvent, validateSessionsCreateParams, validateSessionsTitlePrepareParams, validateSessionsSteerTargetParams, validateSessionsSteerActiveParams, validateSessionsSendParams, validateSessionsReclaimParams, validateSessionsReclaimResult, validateSessionsMoveResult, validateSessionsMessagesSubscribeParams, validateSessionsMessagesUnsubscribeParams, validateSessionsViewerPresenceSetParams, validateSessionsAbortParams, validateSessionsPatchParams, validateSessionsGoalUpdateParams, validateSessionsGoalClearParams, validateSessionsProviderReviewContinueParams, validateSessionsPatchManyParams, validateSessionsPluginPatchParams, validateSessionsResetParams, validateSessionsDeleteParams, validateSessionsAssignOwnerParams, validateSessionsSetInvolvementParams, validateSessionsGroupsListParams, validateSessionsGroupsListResult, validateSessionsGroupsDefaultsParams, validateSessionsGroupsDefaultsResult, validateSessionsGroupsCreateParams, validateSessionsGroupsPutParams, validateSessionsGroupsRenameParams, validateSessionsGroupsUpdateParams, validateSessionsGroupsUpdateResult, validateSessionsGroupsDeleteParams, validateSessionsGroupsMutationResult, validateSessionsCompactParams, validateSessionsBranchesListParams, validateSessionsBranchesSwitchParams, validateSessionsRewindParams, validateSessionsForkParams, validateSessionsUsageParams, validateSessionDiscussionInfoParams, validateSessionDiscussionInfoResult, validateSessionDiscussionOpenParams, validateSessionDiscussionOpenResult, validateSessionGitHubPublishParams, validateSessionGitHubActionParams, validateSessionGitHubReadinessParams, validateSessionGitHubReadinessResult, validateSessionGitHubOptionsParams, validateSessionGitHubStatusParams, validateSessionGitHubConfirmParams, validateSessionsFilesPreviewParams, validateSessionsFilesStatParams, validateSessionsFilesPreviewReleaseParams } from "./validators/sessions.js";
export { validateUsersChannelIdentityParams } from "./validators/users-channel-identity.js";
export { validateConnectParams, validateWorkerAdmissionHandshake, validateWorkerConnectRequestFrame, validateWorkerHeartbeatParams, validateWorkerSessionsSpawnParams, validateWorkerSessionsSendParams, validateWorkerPortalParams, validateWorkerPresenceParams, validateWorkerComputerParams, validateWorkerTranscriptCommitParams, validateWorkerLiveEventParams, validateGatewaySuspendPrepareParams, validateGatewaySuspendPrepareResult, validateGatewaySuspendStatusParams, validateGatewaySuspendStatusResult, validateGatewaySuspendResumeParams, validateGatewaySuspendHandoffParams, validateRequestFrame, validateNodePairListParams, validateNodePairApproveParams, validateNodePairRejectParams, validateNodePairRemoveParams, validateNodeRenameParams, validateNodeListParams, validateNodePluginToolsUpdateParams, validateNodeSkillsUpdateParams, validateWorkerDesktopObserveParams, validateWorkerDesktopObserveResult, validateWorkerDesktopLaunchParams, validateWorkerDesktopLaunchResult, validateNodePendingAckParams, validateNodeDescribeParams, validateNodeInvokeParams, validateNodeInvokeResultParams, validateNodeInvokeProgressParams, validateNodeEventParams, validateNodePresenceActivityPayload, validateNodeHostStatsPayload, validateNodePendingDrainParams, validateNodePendingEnqueueParams, validateDevicePairListParams, validateDevicePairApproveParams, validateDevicePairRejectParams, validateDevicePairRemoveParams, validateDevicePairCodeParams, validateDevicePairSetupCodeParams, validateDevicePairSetupStatusParams, validateDevicePairRenameParams, validateDeviceTokenRotateParams, validateDeviceTokenRevokeParams, validateExecApprovalsNodeGetParams, validateExecApprovalsNodeSetParams, validateExecApprovalsNodeSnapshot } from "./validators/workers.js";
export { validateTemplatesCatalogSearchParams, validateTemplateDraftDocument, validateTemplatesDraftsCreateParams, validateTemplatesDraftsReadParams, validateTemplatesDraftsSaveParams, validateTemplatesDraftsSignInParams, validateTemplatesDraftsReviewParams, validateTemplatesDraftsPublishParams, validateTemplatesCatalogSearchResult, validateTemplatesCatalogDetailParams, validateTemplatesCatalogDetailResult, validateTemplatesCatalogPreviewParams, validateTemplatesCatalogPreviewResult, validateTemplatesStatusParams, validateTemplatesStatusResult, validateTemplatesAddPlanParams, validateTemplatesAddApplyParams, validateTemplatesUpdatePlanParams, validateTemplatesUpdateApplyParams, validateTemplatesRemovePlanParams, validateTemplatesRemoveApplyParams, validateTemplateLifecyclePlanResult, validateCanvasDocumentPreviewParams, validateCanvasDocumentViewParams, validateProjectsCheckoutOptionsParams, validateProjectsListParams, validateProjectsRegisterParams, validateProjectsAddParams, validateProjectsSearchRemoteParams, validateProjectsRemoveParams, validateProjectsMoveSessionOptionsParams, validateProjectsMoveSessionParams, validateProjectsRenameParams, validateWorktreesListParams, validateBoardGetParams, validateBoardUpdateParams, validateBoardWidgetContent, validateBoardWidgetAppViewParams, validateBoardWidgetPutParams, validateBoardWidgetGrantParams, validateBoardEventParams, validateBoardPromptAuthorizeParams, validateBoardDataReadParams, validateBoardActionParams, validateWorktreesCreateParams, validateWorktreesRemoveParams, validateWorktreesRestoreParams, validateWorktreesGcParams, validateWorktreesRecoverRemovalParams, validateWorktreesRetireSnapshotParams, validateWorktreesBranchesParams, validateFsListDirParams, validateFsListDirResult, validateTemplatesAddStatusParams } from "./validators/workspaces.js";
export { validateTemplatesScriptsReviewParams, validateTemplatesScriptsEnableParams } from "./validators/workspaces.js";
export { validatePluginsRecipesParams } from "./validators/integrations.js";
export { validateSessionMemberToolGrantRevokeParams } from "./validators/sessions.js";
export { validateSystemsHistoryParams } from "./validators/operations.js";
export { validateFirstRunWelcomeStartParams, validateFirstRunWelcomeParams } from "./validators/operations.js";
