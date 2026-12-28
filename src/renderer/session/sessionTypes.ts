import type { CodexModelCatalogItem } from '@todex/protocol/todex';
import type { TodeXSession } from './useTodeXSession';

export type ModelCatalog = CodexModelCatalogItem[];

export type AboutSession = Pick<
  TodeXSession,
  'activeWorkspace' | 'connectionState' | 'serverVersion' | 'settings'
>;

export type UsageSession = Pick<TodeXSession, 'usageRecords'>;

export type SubagentsSession = Pick<TodeXSession, 'subagentsByConversation'>;

export type StoresSession = Pick<TodeXSession, 'stores'>;

export type SshLoginSession = Pick<
  TodeXSession,
  'conversations' | 'noWorkspaceBackendId' | 'settingsForBackend' | 'stores' | 'workspaces'
>;

export type WorkspacesSession = Pick<
  TodeXSession,
  'backendConnections' | 'conversations' | 'workspaces'
>;

export type BackendLinksSession = Pick<TodeXSession, 'backendConnections' | 'backendLinkStatus'>;

export type ManagedBackendSession = Pick<
  TodeXSession,
  | 'addBackendConnection'
  | 'backendConnections'
  | 'backendLinkStatus'
  | 'connect'
  | 'onDevicePairingApproved'
  | 'replaceBackendConnection'
  | 'updateBackendConnection'
>;

export type BackendCapabilitiesSession = Pick<TodeXSession, 'backendLinkStatus'>;

export type PanelBackendSession = Pick<
  TodeXSession,
  | 'activeBackendConnectionId'
  | 'backendConnections'
  | 'backendLinkStatus'
  | 'settingsForBackend'
  | 'v2Providers'
  | 'v2ProvidersByBackend'
>;

export type HistoryCleanupSession = PanelBackendSession & Pick<
  TodeXSession,
  'forgetDeletedConversations' | 'getHistoryStorage' | 'purgeConversations' | 'stores'
>;

export type AgentBrowserSettingsSession = PanelBackendSession & Pick<
  TodeXSession,
  'activeWorkspace' | 'workspaces'
>;

export type AgentCallingSettingsSession = PanelBackendSession & Pick<TodeXSession, 'activeWorkspace'>;

export type AgentPresetsSession = PanelBackendSession & Pick<
  TodeXSession,
  'activeWorkspace' | 'modelCatalog'
>;

export type AgentCameraSession = Pick<TodeXSession, 'settings'>;

export type LiveViewSession = Pick<
  TodeXSession,
  'conversations' | 'settings' | 'stores' | 'watchAgentBrowser'
>;

export type GitStatusSession = Pick<
  TodeXSession,
  | 'activeBackendConnectionId'
  | 'activeConversation'
  | 'connectionState'
  | 'selectGitRepo'
  | 'selectedGitRepoByWorkspace'
  | 'settings'
  | 'thinkingConversations'
  | 'workspaces'
>;

export type AgentCallsSession = Pick<
  TodeXSession,
  | 'activeBackendConnectionId'
  | 'agentCallsByConversation'
  | 'agentPresetsById'
  | 'conversations'
  | 'openAgentCallConversation'
  | 'stopAgentCall'
  | 'v2Providers'
  | 'v2ProvidersByBackend'
>;

export type SshPanelSession = PanelBackendSession & Pick<
  TodeXSession,
  'settings' | 'terminalById'
>;

export type CliAgentPageSession = Pick<
  TodeXSession,
  | 'activeBackendConnectionId'
  | 'activeConversation'
  | 'activeWorkspace'
  | 'backendLinkStatus'
  | 'capabilityCatalogs'
  | 'capabilityManager'
  | 'getMcpServerConfig'
  | 'previewSkillResource'
  | 'refreshCapabilityCatalog'
  | 'selectedSkills'
  | 'settings'
  | 'toggleCatalogSkill'
  | 'v2Providers'
>;

export type CliManagerSession = PanelBackendSession & CliAgentPageSession & Pick<
  TodeXSession,
  'refreshAfterAgentProviderChange'
>;

export type BackendSettingsSession = PanelBackendSession & Pick<
  TodeXSession,
  | 'addBackendConnection'
  | 'connect'
  | 'disconnect'
  | 'historyEncryption'
  | 'onDevicePairingApproved'
  | 'removeBackendConnection'
  | 'replaceBackendConnection'
  | 'updateBackendConnection'
  | 'workspacesLostWithBackends'
>;

export type MeshSettingsSession = BackendLinksSession & Pick<
  TodeXSession,
  'meshGroups' | 'workspacesLostWithBackends'
>;

export type SmartWorkModeSession = Pick<
  TodeXSession,
  | 'capabilityCatalogs'
  | 'loadMoreProviderModels'
  | 'modelCatalog'
  | 'providerModels'
  | 'providerModelsMeta'
  | 'refreshCapabilityCatalog'
  | 'setSmartWorkMode'
  | 'smartWorkMode'
  | 'smartWorkModeHydrated'
  | 'v2Providers'
>;

export type CustomAgentDialogSession = Pick<
  TodeXSession,
  'fetchAgentCalling' | 'loadMoreProviderModels' | 'modelCatalog' | 'providerModels' | 'providerModelsMeta' | 'v2Providers'
>;

export type DevicePairingSession = Pick<
  TodeXSession,
  'backendConnections' | 'onDevicePairingApproved'
>;

export type ContainerPrepSession = BackendLinksSession & Pick<
  TodeXSession,
  'setBackendPrepareGate' | 'setInstallableProviders' | 'settingsForBackend' | 'v2ProvidersByBackend'
>;

export type ContainerFreezeBaseSession = ManagedBackendSession & Pick<
  TodeXSession,
  | 'activeConversationId'
  | 'activeWorkspace'
  | 'conversationRuntimeById'
  | 'conversations'
  | 'disconnect'
  | 'terminalById'
  | 'thinkingConversations'
  | 'turnIds'
  | 'workspaces'
>;

export type ContainerFreezerSession = ContainerFreezeBaseSession & Pick<
  TodeXSession,
  'setBackendWakeGate'
>;

export type ContainerSettingsSession = ContainerFreezeBaseSession;

export type IpcConflictsSession = Pick<
  TodeXSession,
  | 'backendConnections'
  | 'hydrated'
  | 'meshGroups'
  | 'replaceBackendConnection'
  | 'resumeStandbyConnection'
>;

export type ContainerWorkspaceFlowSession = ManagedBackendSession & Pick<
  TodeXSession,
  'conversations' | 'createWorkspace' | 'settingsForBackend' | 'workspaces'
>;

export type ArrangeDetailSession = Pick<
  TodeXSession,
  | 'chatDrafts'
  | 'conversationRuntimeById'
  | 'hasConversationHistory'
  | 'loadMoreProviderModels'
  | 'modelCatalog'
  | 'prepareTaskDraft'
  | 'providerModelsByBackend'
  | 'providerModelsMetaByBackend'
  | 'recoverConversation'
  | 'refreshFollowUpQueue'
  | 'resolveDefaultScheduleConfig'
  | 'selectConversation'
  | 'sendScheduledNow'
  | 'smartWorkMode'
  | 'updateScheduledConversation'
>;

export type ArrangePanelSession = ArrangeDetailSession & PanelBackendSession & Pick<
  TodeXSession,
  | 'activeConversation'
  | 'conversations'
  | 'scheduleConversation'
  | 'scheduleTaskAt'
  | 'workspaces'
>;

export type HomePanelSession = Pick<
  TodeXSession,
  | 'activeBackendConnectionId'
  | 'activeConversationId'
  | 'activeWorkspaceId'
  | 'agentCallChildren'
  | 'agentCallsByConversation'
  | 'backendConnections'
  | 'backendLinkStatus'
  | 'conversations'
  | 'createConversation'
  | 'noWorkspaceBackendId'
  | 'pendingRequests'
  | 'readSyncBackends'
  | 'renameConversation'
  | 'renameWorkspace'
  | 'selectConversation'
  | 'selectWorkspace'
  | 'settings'
  | 'stores'
  | 'turnIds'
  | 'updateWorkspace'
  | 'usageRecords'
  | 'workspaces'
>;
