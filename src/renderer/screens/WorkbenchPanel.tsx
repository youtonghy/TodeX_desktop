import type { TodeXSession } from '../session/useTodeXSession';
import { isSystemWorkbenchTab, type OpenPanelOptions, type WorkbenchItem, type WorkbenchRequest, type WorkbenchTab } from '../lib/panels';
import { type ComponentType, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { slots } from '../platform/slots';
import { type MessageKey, t, useT } from '../i18n';
import { IconAddLine, IconChat3Line, IconCloseLine, IconComputerLine, IconFileTextLine, IconFolder3Line, IconGitBranchLine, IconGlobalLine, IconRobot2Line, IconServerLine, IconTeamLine, IconTerminalBoxLine, IconTerminalWindowLine } from '@/components/foundations/icons/icons';
import { normalizeRemoteFilesBinding, type RemoteFilesBinding } from '../session/fileSources';
import { normalizeWorkbenchLayout } from '../session/workbenchLayout';
import { setWorkbenchItemsForScope, workbenchTabsStorageKey } from '../session/workbenchTabs';
import { backendApi, terminalIdForConversation, type TerminalTarget } from '../session/helpers';
import { sameRecordValues, useRuntimeSelector } from '../session/conversationStore';
import { isNotFoundError, type SshExecRun } from '@todex/protocol/ssh';
import type { ConversationRuntime } from '@todex/protocol/conversationRuntime';
import { useWorkbenchTabAxis } from '../session/workbenchTabAxis';
import { platform } from '../platform';
import { rememberSessionSshExecTabs, sessionSshExecTabsFor, useSshExecClear, visibleSshExecs } from '../session/sshExecTabs';
import { createSideChat, MAX_SIDE_CHATS, SideChatPane } from './SideChatPane';
import { toast } from '@/components/ui/toast-store';
import { forgetTerminalActivity, terminalActivity, useTerminalActivity } from '../session/terminalActivity';
import { terminalViews } from '../session/terminal/terminalViewPool';
import { type ShortcutId, useAppShortcuts, workbenchTabShortcut } from '../lib/shortcuts';
import { cx } from '@/utils/cx';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { Focusable, Pressable } from 'react-aria-components';
import { ShortcutHint } from '../components/ShortcutHint';
import { IconAction } from '@/components/ui/icon-action';
import { Menu, MenuItem, MenuPopover, MenuTrigger } from '@/components/ui/menu';
import { PillTabList } from '@/components/base/tabs/pill-tab';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SshExecPane } from '../components/ssh/SshExecPane';
import { SubagentsPanel } from './SubagentsPanel';
import { AgentCallsPanel } from './AgentCallsPanel';
import { ComputerLivePane } from '../components/ComputerLiveView';
import { AgentBrowserLiveView } from '../components/AgentBrowserLiveView';
import { ConfirmDialog } from '@/components/ui/modal';
import { Badge } from '@/components/base/badges/badge';
import type { SubagentRun } from '@todex/protocol/v2';
import { type AgentCallSession, isActiveAgentCallStatus } from '@todex/protocol/agentCalling';
import { TerminalPane } from '../components/workbench/WorkbenchTerminalPane';
import { FilesPane } from '../components/workbench/WorkbenchFilesPane';
import { FilePreviewPane } from '../components/workbench/WorkbenchFilePreviewPane';
import { GitDiffPane } from '../components/workbench/WorkbenchGitDiffPane';
import { fileIcon } from '../components/workbench/fileIcons';
import { classifyFilePreview, fileNameOf } from '../lib/filePreviewPolicy';

type Props = {
  scopeKey?: string;
  /** A private conversation's scope: its tabs are never loaded or saved. */
  ephemeral?: boolean;
  /** The panel is on screen (the aside is open); live views pause while it is not. */
  shown?: boolean;
  onTargetConsumed?: () => void;
  session: TodeXSession;
  tab: WorkbenchTab;
  target?: OpenPanelOptions;
  onTabChange: (tab: WorkbenchTab) => void;
  closeRequestRef?: RefObject<() => boolean>;
  /** SSH view scope: tabs are opened from the SSH view, not the + menu. */
  sshMode?: boolean;
  /** Backend the SSH terminals and remote file tabs run on (default: the
   * focused backend). */
  sshBackendId?: string;
  /** Ordered queue; ids increase monotonically. */
  requests?: WorkbenchRequest[];
  /** Every request with an id up to and including this one was applied. */
  onRequestsHandled?: (lastId: number) => void;
  onItemsChange?: (items: WorkbenchItem[]) => void;
};

type StoredWorkbenchState = {
  items: WorkbenchItem[];
  activeId: string;
};

/** Types written to the tab store; 'ssh-exec', 'subagents', 'agent-calls', 'agent-browser' and 'agent-computer' tabs are session-only. */
const WORKBENCH_TYPES = new Set<WorkbenchTab>(['terminal', ...(slots.BrowserPane ? ['browser' as const] : []), 'files', 'file-preview', 'git-diff', 'chat']);

const WORKBENCH_LABEL_KEYS: Record<WorkbenchTab, MessageKey> = {
  terminal: 'workbench.tabTerminal',
  browser: 'workbench.tabBrowser',
  files: 'workbench.tabFiles',
  'file-preview': 'workbench.tabFilePreview',
  'git-diff': 'workbench.tabGitDiff',
  chat: 'workbench.tabChat',
  'ssh-exec': 'workbench.tabSshExec',
  subagents: 'app.subagents',
  'agent-calls': 'agentCalls.title',
  'agent-browser': 'agentBrowser.title',
  'agent-computer': 'computerSettings.title',
};

const workbenchLabel = (tab: WorkbenchTab) => t(WORKBENCH_LABEL_KEYS[tab]);

const WORKBENCH_ICONS = {
  terminal: IconTerminalBoxLine,
  browser: IconGlobalLine,
  files: IconFolder3Line,
  'file-preview': IconFileTextLine,
  'git-diff': IconGitBranchLine,
  chat: IconChat3Line,
  'ssh-exec': IconTerminalWindowLine,
  subagents: IconRobot2Line,
  'agent-calls': IconTeamLine,
  'agent-browser': IconGlobalLine,
  'agent-computer': IconComputerLine,
};

const REMOTE_ICONS = {
  terminal: IconServerLine,
  files: IconFolder3Line,
};

export type IconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;

/** `sessionItems` are this app session's session-only tabs for the scope; they
 * follow the stored tabs and may hold the stored active tab. */
function parseStoredWorkbenchState(value: unknown, sessionItems: WorkbenchItem[] = []): StoredWorkbenchState {
  if (!value || typeof value !== 'object') return { items: sessionItems, activeId: sessionItems[0]?.id ?? '' };
  const candidate = value as Partial<StoredWorkbenchState>;
  const seen = new Set<string>();
  const items = Array.isArray(candidate.items)
    ? candidate.items.filter((item): item is WorkbenchItem => {
      if (!item || typeof item !== 'object') return false;
      const entry = item as Partial<WorkbenchItem>;
      if (typeof entry.id !== 'string' || seen.has(entry.id)) return false;
      if (typeof entry.title !== 'string' || !WORKBENCH_TYPES.has(entry.type as WorkbenchTab)) return false;
      if (entry.type === 'file-preview' && !entry.target?.filePath) return false;
      seen.add(entry.id);
      return true;
    })
    : [];
  const restored = [...items.map(normalizeWorkbenchItem), ...sessionItems.filter(item => !seen.has(item.id))];
  const activeId = typeof candidate.activeId === 'string' && restored.some((item) => item.id === candidate.activeId)
    ? candidate.activeId
    : restored[0]?.id ?? '';
  return { items: restored, activeId };
}

function normalizeWorkbenchItem(item: WorkbenchItem): WorkbenchItem {
  const host = item.type === 'terminal' && typeof item.ssh?.host === 'string' ? item.ssh.host.trim() : '';
  const remote = item.type === 'files' || item.type === 'file-preview' || item.type === 'browser'
    ? normalizeRemoteFilesBinding(item.remote)
    : undefined;
  const chatId = item.type === 'chat' && typeof item.chat?.conversationId === 'string' ? item.chat.conversationId : '';
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    target: normalizeWorkbenchLayout({ target: item.target }).target,
    ...(host ? { ssh: { host } } : {}),
    ...(remote ? { remote } : {}),
    ...(chatId ? { chat: { conversationId: chatId } } : {}),
  };
}

function v2Api(session: TodeXSession) {
  return backendApi(session.settings);
}

function placeholderFiles(): Record<string, { title: string; language: string; body: string }> {
  return {
    readme: {
      title: 'README.md',
      language: 'markdown',
      body: t('workbench.placeholderReadme'),
    },
    agent: {
      title: 'AGENTS.md',
      language: 'markdown',
      body: t('workbench.placeholderAgents'),
    },
    package: {
      title: 'package.json',
      language: 'json',
      body: '{\n  "name": "workspace",\n  "private": true\n}',
    },
  };
}

export function WorkbenchPanel({ session, tab, target, onTabChange, scopeKey = session.activeConversation?.id || '', ephemeral = false, shown = true, onTargetConsumed, closeRequestRef, sshMode = false, sshBackendId: sshBackendProp, requests, onRequestsHandled, onItemsChange }: Props) {
  const t = useT();
  const { BrowserPane } = slots;
  // What the tabs show of each conversation's runtime (SSH runs, browser
  // actions); a streamed delta changes neither.
  const tabRuntimes = useRuntimeSelector(session.stores, (runtimes) => {
    const map: Record<string, { sshExecs: SshExecRun[]; browserActions: ConversationRuntime['desktopBrowser']['actions'] }> = {};
    for (const [id, runtime] of Object.entries(runtimes)) map[id] = { sshExecs: runtime.sshExecs, browserActions: runtime.desktopBrowser?.actions };
    return map;
  }, (left, right) => sameRecordValues(left, right, (a, b) => a.sshExecs === b.sshExecs && a.browserActions === b.browserActions));
  const storageKey = workbenchTabsStorageKey(scopeKey);
  const [items, setItems] = useState<WorkbenchItem[]>([]);
  const [activeId, setActiveId] = useState('');
  const [restored, setRestored] = useState(false);
  const [previewRefreshById, setPreviewRefreshById] = useState<Record<string, number>>({});
  const dirtyPreviewIdsRef = useRef<Set<string>>(new Set());
  const tabSeqRef = useRef(0);
  const vertical = useWorkbenchTabAxis() === 'vertical';
  const sshBackendId = sshBackendProp || session.activeBackendConnectionId;
  const sshSettings = session.settingsForBackend(sshBackendId);
  const requestedTargetRef = useRef(target);
  const openedTargetRef = useRef<{ target: OpenPanelOptions; tab: WorkbenchTab } | null>(null);
  requestedTargetRef.current = target;
  // Side chat tabs persist once their conversation exists on the backend.
  const sentChatKey = items.flatMap((item) => {
    const id = item.chat?.conversationId;
    return id && session.conversations.some((conversation) => conversation.id === id && conversation.v2ConversationId) ? [id] : [];
  }).join('\n');
  const sentChatIds = useMemo(() => new Set(sentChatKey ? sentChatKey.split('\n') : []), [sentChatKey]);

  useEffect(() => {
    let cancelled = false;
    if (ephemeral) {
      setRestored(true);
      return () => { cancelled = true; };
    }
    void platform.store.get(storageKey)
      .then((value) => {
        if (cancelled) return;
        const stored = parseStoredWorkbenchState(value, sessionSshExecTabsFor(storageKey));
        setItems(stored.items);
        setActiveId(stored.activeId);
        const active = stored.items.find((item) => item.id === stored.activeId);
        if (active && !requestedTargetRef.current?.filePath && !requestedTargetRef.current?.url) onTabChange(active.type);
      })
      .catch((reason) => {
        console.error('Failed to restore workbench tabs', reason);
      })
      .finally(() => {
        if (!cancelled) setRestored(true);
      });
    return () => { cancelled = true; };
  }, [ephemeral, onTabChange, storageKey]);

  useEffect(() => {
    if (!restored) return;
    rememberSessionSshExecTabs(storageKey, items);
    if (ephemeral) return;
    // A side chat that was never sent has no history to come back to (its
    // composer text is kept in memory only), so only sent ones persist.
    const persisted = items
      .filter(item => WORKBENCH_TYPES.has(item.type) && (item.type !== 'chat' || sentChatIds.has(item.chat?.conversationId ?? '')))
      .map(normalizeWorkbenchItem);
    void platform.store.set(storageKey, { items: persisted, activeId } satisfies StoredWorkbenchState)
      .catch((reason) => {
        console.error('Failed to persist workbench tabs', reason);
      });
  }, [activeId, ephemeral, items, restored, sentChatIds, storageKey]);

  useEffect(() => {
    if (!restored) return;
    if (target?.filePath || target?.url) return;
    if (items.some(item => item.id === activeId && item.type === tab)) return;
    const next = items.find((item) => item.type === tab);
    if (next && next.id !== activeId) {
      setActiveId(next.id);
    }
  }, [activeId, items, restored, tab, target?.filePath, target?.url]);

  const openFileInWorkbench = useCallback((filePath: string, remote?: RemoteFilesBinding) => {
    const route = classifyFilePreview(filePath, { browserPreviewSupported: Boolean(BrowserPane) });
    const targetType: WorkbenchTab = route.kind === 'browser' ? 'browser' : 'file-preview';
    const remoteId = remote?.connectionId ?? '';
    const existing = itemsRef.current.find((item) => (
      item.type === targetType
      && item.target?.filePath === filePath
      && (item.remote?.connectionId ?? '') === remoteId
    ));
    if (existing) {
      activeIdRef.current = existing.id;
      setActiveId(existing.id);
      setPreviewRefreshById((current) => ({ ...current, [existing.id]: (current[existing.id] ?? 0) + 1 }));
      onTabChange(existing.type);
      return;
    }
    const seq = ++tabSeqRef.current;
    const item: WorkbenchItem = {
      id: `${targetType}-${Date.now()}-${seq}`,
      type: targetType,
      title: fileNameOf(filePath) || workbenchLabel(targetType),
      target: { filePath },
      ...(remote ? { remote } : {}),
    };
    itemsRef.current = [...itemsRef.current, item];
    setItems((current) => [...current, item]);
    activeIdRef.current = item.id;
    setActiveId(item.id);
    onTabChange(item.type);
  }, [BrowserPane, onTabChange]);

  useEffect(() => {
    if (!restored || !target) return;
    if ((tab === 'file-preview' || tab === 'files' || tab === 'browser') && target.filePath) {
      if (openedTargetRef.current?.target === target && openedTargetRef.current.tab === tab) return;
      openedTargetRef.current = { target, tab };
      openFileInWorkbench(target.filePath);
      onTargetConsumed?.();
      return;
    }
    if (tab === 'browser' && target.url) {
      if (openedTargetRef.current?.target === target && openedTargetRef.current.tab === tab) return;
      openedTargetRef.current = { target, tab };
      const existing = itemsRef.current.find(item => item.id === activeIdRef.current && item.type === 'browser' && !item.target?.filePath)
        ?? itemsRef.current.find(item => item.type === 'browser' && !item.target?.filePath);
      if (existing) {
        activeIdRef.current = existing.id;
        setActiveId(existing.id);
        return;
      }
      const seq = ++tabSeqRef.current;
      const count = itemsRef.current.filter(item => item.type === 'browser').length + 1;
      const item: WorkbenchItem = { id: `browser-${Date.now()}-${seq}`, type: 'browser', title: `${workbenchLabel('browser')} ${count}` };
      itemsRef.current = [...itemsRef.current, item];
      setItems(current => [...current, item]);
      activeIdRef.current = item.id;
      setActiveId(item.id);
    }
    // Consume an explicit open request, including repeated clicks on one path.
    // Tab-list changes alone must not steal focus from a manually selected tab.
  }, [onTargetConsumed, openFileInWorkbench, restored, tab, target]);

  const updateTabTarget = useCallback((id: string, nextTarget: OpenPanelOptions) => {
    setItems(current => current.some(item => item.id === id && item.target !== nextTarget)
      ? current.map(item => item.id === id ? { ...item, target: nextTarget } : item) : current);
    if (id === activeId && items.some(item => item.id === id && item.type === tab)
      && nextTarget === requestedTargetRef.current) onTargetConsumed?.();
  }, [activeId, items, onTargetConsumed, tab]);

  const active = items.find((item) => item.id === activeId) ?? null;
  const workspace = session.activeWorkspace;
  const conversation = session.activeConversation;
  // Identity follows the workspace/conversation records, so terminal effects
  // re-run exactly when they did before targets were introduced.
  const workspaceTerminalTarget = useMemo<TerminalTarget | null>(
    () => (workspace && conversation ? { kind: 'workspace', workspace, conversation } : null),
    [conversation, workspace],
  );
  const addTab = (type: WorkbenchTab) => {
    if (!restored) return;
    let chat: WorkbenchItem['chat'];
    if (type === 'chat') {
      if (items.filter((item) => item.type === 'chat').length >= MAX_SIDE_CHATS) {
        toast.warning(t('sideChat.tooMany', { count: MAX_SIDE_CHATS }));
        return;
      }
      const conversationId = createSideChat(session);
      if (!conversationId) return;
      chat = { conversationId };
    }
    const count = items.filter((item) => item.type === type).length + 1;
    const item: WorkbenchItem = { id: `${type}-${Date.now()}`, type, title: `${workbenchLabel(type)} ${count}`, ...(chat ? { chat } : {}) };
    setItems((current) => [...current, item]);
    setActiveId(item.id);
    onTabChange(type);
  };
  // The tabs and the active one as they are now, for picking the tab that
  // takes over a closed active one. Kept current on each close too, so
  // several closes in one event (queued close requests) see each other.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // The replacement is chosen here, not inside setItems' updater: an updater
  // runs during render (twice under StrictMode), where setting the active tab
  // and App's tab is a setState-in-render error.
  const removeTab = useCallback((id: string) => {
    const current = itemsRef.current;
    const index = current.findIndex((item) => item.id === id);
    if (index < 0) return;
    const next = current.filter((item) => item.id !== id);
    itemsRef.current = next;
    setItems((items) => items.filter((item) => item.id !== id));
    if (id !== activeIdRef.current) return;
    const replacement = next[Math.max(0, index - 1)] ?? next[0];
    activeIdRef.current = replacement?.id ?? '';
    setActiveId(activeIdRef.current);
    if (replacement) onTabChange(replacement.type);
  }, [onTabChange]);

  // Closing a terminal tab that holds a live PTY stops the backend PTY
  // instead of leaving it running in the background; closing a remote files
  // tab closes its backend connection. Agent SSH, Subagents and Agent calls tabs stay.
  const [confirmCloseId, setConfirmCloseId] = useState('');
  const closeTab = useCallback((id: string, confirmed = false) => {
    const item = items.find((entry) => entry.id === id);
    if (item && isSystemWorkbenchTab(item.type)) return;
    if (!confirmed && item?.type === 'file-preview' && dirtyPreviewIdsRef.current.has(id)) {
      if (!window.confirm(t('filePreview.discardChanges'))) return;
    }
    // Shell integration knows when a command is still running: ask first.
    if (!confirmed && item?.type === 'terminal' && terminalActivity(terminalIdForConversation(scopeKey, id)).commandRunning) {
      setConfirmCloseId(id);
      return;
    }
    dirtyPreviewIdsRef.current.delete(id);
    if (item?.type === 'terminal') {
      forgetTerminalActivity(terminalIdForConversation(scopeKey, id));
      terminalViews.close(session.terminalStreams.get(terminalIdForConversation(scopeKey, id)));
    }
    const terminal = item?.type === 'terminal' ? session.terminalById[terminalIdForConversation(scopeKey, id)] : undefined;
    if (item && terminal && (terminal.status === 'running' || terminal.status === 'starting' || terminal.status === 'stopping')) {
      session.stopTerminalSession(terminalIdForConversation(scopeKey, id), item.ssh ? sshSettings.tenantId : session.activeWorkspace?.tenantId || session.settings.tenantId);
    }
    if (item?.remote) {
      const { connectionId, label } = item.remote;
      const stillReferenced = itemsRef.current.some((entry) => entry.id !== id && entry.remote?.connectionId === connectionId);
      if (!stillReferenced) {
        void backendApi(sshSettings).closeRemoteConnection(connectionId).catch((reason) => {
          // Already dropped by the backend (idle timeout or restart) is fine.
          if (isNotFoundError(reason)) return;
          toast.danger(t('ssh.remote.closeFailed', { label, error: reason instanceof Error ? reason.message : String(reason) }));
        });
      }
    }
    removeTab(id);
  }, [items, removeTab, scopeKey, session, sshSettings, t]);

  /** Shows `conversationId` in side chat tab `id`; a conversation already
   * open in another side chat tab is selected there instead. */
  const showInChatTab = useCallback((id: string, conversationId: string) => {
    const other = itemsRef.current.find((item) => item.id !== id && item.chat?.conversationId === conversationId);
    if (other) {
      setActiveId(other.id);
      onTabChange('chat');
      return;
    }
    setItems(current => current.map(item => item.id === id ? { ...item, chat: { conversationId } } : item));
  }, [onTabChange]);
  const newChatInTab = useCallback((id: string) => {
    const conversationId = createSideChat(session);
    if (conversationId) showInChatTab(id, conversationId);
  }, [session, showInChatTab]);

  /** Shows `conversationId` in a side chat tab, beside the main view: the tab
   * already holding it is selected, otherwise a new one opens (an agent
   * call's child conversation, which the conversation list leaves out). */
  const openInSideChat = useCallback((conversationId: string) => {
    const current = itemsRef.current;
    const showing = current.find((item) => item.chat?.conversationId === conversationId);
    if (showing) {
      setActiveId(showing.id);
      onTabChange('chat');
      return;
    }
    if (current.filter((item) => item.type === 'chat').length >= MAX_SIDE_CHATS) {
      toast.warning(t('sideChat.tooMany', { count: MAX_SIDE_CHATS }));
      return;
    }
    const count = current.filter((item) => item.type === 'chat').length + 1;
    const item: WorkbenchItem = { id: `chat-${Date.now()}`, type: 'chat', title: `${workbenchLabel('chat')} ${count}`, chat: { conversationId } };
    itemsRef.current = [...current, item];
    setItems((items) => [...items, item]);
    setActiveId(item.id);
    onTabChange('chat');
  }, [onTabChange]);

  const updateRemoteBinding = useCallback((id: string, remote: RemoteFilesBinding) => {
    const previousId = itemsRef.current.find((item) => item.id === id)?.remote?.connectionId;
    setItems(current => current.map((item) => {
      if (item.id === id) return { ...item, remote, title: remote.label };
      if (previousId && item.remote?.connectionId === previousId) return { ...item, remote };
      return item;
    }));
  }, []);

  useEffect(() => { onItemsChange?.(items); }, [items, onItemsChange]);
  useEffect(() => {
    if (restored && scopeKey) setWorkbenchItemsForScope(scopeKey, items);
  }, [items, restored, scopeKey]);

  const handledRequestRef = useRef(0);
  /** SSH tabs opened during this mount connect at once; restored ones wait for Connect. */
  const freshSshTabsRef = useRef(new Set<string>());
  useEffect(() => {
    if (!restored || !requests?.length) return;
    const pending = requests.filter(request => request.id > handledRequestRef.current);
    if (!pending.length) return;
    handledRequestRef.current = pending[pending.length - 1].id;
    onRequestsHandled?.(handledRequestRef.current);
    let opened: WorkbenchItem | null = null;
    const added: WorkbenchItem[] = [];
    for (const request of pending) {
      if (request.kind === 'close') {
        if (items.some(item => item.id === request.itemId)) closeTab(request.itemId);
        continue;
      }
      if (request.kind === 'agent-computer') {
        const existing = [...items, ...added].find(item => item.agentComputer?.conversationId === request.conversationId);
        if (existing) {
          opened = existing;
          continue;
        }
        const item: WorkbenchItem = { id: `agent-computer-${Date.now()}-${request.id}`, type: 'agent-computer', title: t('computerSettings.title'), agentComputer: { conversationId: request.conversationId } };
        added.push(item);
        opened = item;
        continue;
      }
      if (request.kind === 'agent-browser') {
        const existing = [...items, ...added].find(item => item.agentBrowser?.conversationId === request.conversationId);
        if (existing) {
          opened = existing;
          continue;
        }
        const item: WorkbenchItem = { id: `agent-browser-${Date.now()}-${request.id}`, type: 'agent-browser', title: t('agentBrowser.title'), agentBrowser: { conversationId: request.conversationId } };
        added.push(item);
        opened = item;
        continue;
      }
      if (request.kind === 'browser') {
        const count = [...items, ...added].filter(item => item.type === 'browser').length + 1;
        const item: WorkbenchItem = { id: `browser-${Date.now()}-${request.id}`, type: 'browser', title: `${workbenchLabel('browser')} ${count}`, target: { url: request.url } };
        added.push(item);
        opened = item;
        continue;
      }
      if (request.kind === 'ssh-exec' || request.kind === 'subagents' || request.kind === 'agent-calls') {
        // One tab per conversation and kind: reuse it, or create it.
        const { kind, conversationId } = request;
        const existing = [...items, ...added].find(item => (kind === 'ssh-exec' ? item.sshExec : kind === 'subagents' ? item.subagents : item.agentCalls)?.conversationId === conversationId);
        if (existing) {
          opened = existing;
          continue;
        }
        const item: WorkbenchItem = { id: `${kind}-${Date.now()}-${request.id}`, type: kind, title: workbenchLabel(kind), ...(kind === 'ssh-exec' ? { sshExec: { conversationId } } : kind === 'subagents' ? { subagents: { conversationId } } : { agentCalls: { conversationId } }) };
        added.push(item);
        opened = item;
        continue;
      }
      const id = `${request.kind === 'ssh-terminal' ? 'terminal' : 'files'}-${Date.now()}-${request.id}`;
      const item: WorkbenchItem = request.kind === 'ssh-terminal'
        ? { id, type: 'terminal', title: request.host, ssh: { host: request.host } }
        : { id, type: 'files', title: request.remote.label, remote: request.remote };
      if (item.ssh) freshSshTabsRef.current.add(item.id);
      added.push(item);
      opened = item;
    }
    if (added.length) setItems(current => [...current, ...added]);
    if (opened) {
      setActiveId(opened.id);
      onTabChange(opened.type);
    }
  }, [closeTab, items, onRequestsHandled, onTabChange, requests, restored, t]);

  // The shortcut is consumed on an Agent SSH, Subagents or Agent calls tab (which stays),
  // rather than falling back to closing the window.
  const closeActiveTab = useCallback(() => {
    if (!activeId) return false;
    closeTab(activeId);
    return true;
  }, [activeId, closeTab]);

  useEffect(() => {
    if (!closeRequestRef) return undefined;
    closeRequestRef.current = closeActiveTab;
    return () => { closeRequestRef.current = () => false; };
  }, [closeRequestRef, closeActiveTab]);

  const selectTab = (item: WorkbenchItem) => {
    setActiveId(item.id);
    onTabChange(item.type);
  };
  const [newTabMenuOpen, setNewTabMenuOpen] = useState(false);
  const shortcutHandlers: Partial<Record<ShortcutId, () => void>> = {};
  if (shown) {
    items.forEach((item, index) => {
      const id = workbenchTabShortcut(index);
      if (id) shortcutHandlers[id] = () => selectTab(item);
    });
    if (!sshMode && restored) shortcutHandlers.newWorkbenchTab = () => setNewTabMenuOpen(true);
  }
  useAppShortcuts(shortcutHandlers);

  const tabStrip = items.map((item, index) => {
    const tabShortcut = workbenchTabShortcut(index);
    const Icon = item.type === 'file-preview'
      ? (item.target?.filePath ? fileIcon(fileNameOf(item.target.filePath)) : WORKBENCH_ICONS['file-preview'])
      : item.ssh || (item.remote && item.type === 'files')
        ? REMOTE_ICONS[item.type === 'terminal' ? 'terminal' : 'files']
        : WORKBENCH_ICONS[item.type];
    const workspacePath = session.activeWorkspace?.path;
    const location = isSystemWorkbenchTab(item.type)
      ? ''
      : item.type === 'agent-browser'
      ? [...(tabRuntimes[item.agentBrowser?.conversationId ?? '']?.browserActions ?? [])].reverse().find(action => action.url)?.url || ''
      : item.type === 'agent-computer'
      ? ''
      : item.type === 'chat'
      ? session.conversations.find(conversation => conversation.id === item.chat?.conversationId)?.title?.trim() || t('chat.newConversation')
      : item.ssh
      ? `ssh ${item.ssh.host}`
      : item.type === 'file-preview'
        ? (item.remote ? `${item.remote.label} ${item.target?.filePath ?? ''}`.trim() : item.target?.filePath || '')
        : item.remote
          ? `${item.remote.label}${item.target?.filePath ? ` ${item.target.filePath}` : ''}`
          : item.type === 'terminal'
            ? session.terminalById[terminalIdForConversation(scopeKey, item.id)]?.cwd || workspacePath
            : item.type === 'browser'
              ? item.target?.url || item.target?.filePath || ''
              : workspacePath;
    const title = isSystemWorkbenchTab(item.type) ? workbenchLabel(item.type) : location ? `${workbenchLabel(item.type)} ${location}` : item.title;
    const isActive = item.id === activeId;
    const closable = !isSystemWorkbenchTab(item.type);
    const tabIconClass = cx('size-4 transition-opacity duration-150', closable && isActive && 'group-hover/tab:opacity-0 group-focus-within/tab:opacity-0 [@media(hover:none)]:opacity-0');
    return (
      <div
        key={item.id}
        // The pill list slides its selection background under this slot.
        data-pill-selected={isActive ? '' : undefined}
        data-pill-variant="blue"
        className="group/tab relative z-10 flex size-9 shrink-0 items-center justify-center"
      >
        <TooltipTrigger delay={200}>
          <Focusable>
            <button
              type="button" aria-label={title} aria-pressed={isActive}
              className={cx(
                'flex size-9 cursor-pointer items-center justify-center rounded-full outline-none',
                'transition-colors duration-150 ease focus-visible:ring-2 focus-visible:ring-border-focus-ring',
                isActive ? 'text-accent-500' : 'text-foreground-icon-secondary hover:bg-pill-tab-blue-hover-background hover:text-foreground-icon-primary',
              )}
              onClick={() => selectTab(item)}
            >
              {item.sshExec ? (
                <SshExecTabIcon conversationId={item.sshExec.conversationId} runs={tabRuntimes[item.sshExec.conversationId]?.sshExecs} className={tabIconClass} />
              ) : item.subagents ? (
                <SubagentsTabIcon runs={session.subagentsByConversation[item.subagents.conversationId]} className={tabIconClass} />
              ) : item.agentCalls ? (
                <AgentCallsTabIcon calls={session.agentCallsByConversation[item.agentCalls.conversationId]} className={tabIconClass} />
              ) : item.type === 'terminal' ? (
                <TerminalTabIcon terminalId={terminalIdForConversation(scopeKey, item.id)} icon={Icon} className={tabIconClass} />
              ) : <Icon aria-hidden="true" className={tabIconClass} />}
            </button>
          </Focusable>
          <Tooltip placement={vertical ? 'right' : 'bottom'} className="max-w-sm break-all">
            {item.type === 'terminal' ? <TerminalTabTitle terminalId={terminalIdForConversation(scopeKey, item.id)} fallback={title} /> : title}
          </Tooltip>
        </TooltipTrigger>
        {tabShortcut ? <ShortcutHint id={tabShortcut} compact className="absolute -top-1 -end-1 z-20" /> : null}
        {closable ? (
          <IconAction
            icon={IconCloseLine} size="xs" aria-label={t('workbench.closeTab', { title })}
            className={cx(
              'pointer-events-none absolute inset-0 m-auto rounded-full opacity-0 transition-[opacity,background-color,color]',
              isActive && 'group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
            )}
            onClick={() => closeTab(item.id)}
          />
        ) : null}
      </div>
    );
  });

  const newTabDropdown = (
    <MenuTrigger isOpen={newTabMenuOpen} onOpenChange={setNewTabMenuOpen}>
      <span className="relative inline-flex shrink-0">
        <Pressable isDisabled={!restored}>
          <IconAction icon={IconAddLine} aria-label={t('workbench.newTab')} disabled={!restored} />
        </Pressable>
        <ShortcutHint id="newWorkbenchTab" compact className="absolute -top-1 -end-1 z-20" />
      </span>
      <MenuPopover placement={vertical ? 'right top' : 'bottom end'}>
        <Menu aria-label={t('workbench.newTab')} onAction={(key) => addTab(String(key) as WorkbenchTab)}>
          <MenuItem id="terminal" icon={WORKBENCH_ICONS.terminal} textValue={t('workbench.tabTerminal')}>{t('workbench.tabTerminal')}</MenuItem>
          {slots.BrowserPane ? <MenuItem id="browser" icon={WORKBENCH_ICONS.browser} textValue={t('workbench.tabBrowser')}>{t('workbench.tabBrowser')}</MenuItem> : null}
          <MenuItem id="files" icon={WORKBENCH_ICONS.files} textValue={t('workbench.tabFiles')}>{t('workbench.tabFiles')}</MenuItem>
          <MenuItem id="git-diff" icon={WORKBENCH_ICONS['git-diff']} textValue="Git Diff">Git Diff</MenuItem>
          <MenuItem id="chat" icon={WORKBENCH_ICONS.chat} textValue={t('workbench.tabChat')}>{t('workbench.tabChat')}</MenuItem>
        </Menu>
      </MenuPopover>
    </MenuTrigger>
  );

  // Remounts when nothing is selected so the sliding pill does not linger.
  const tabList = items.length ? (
    <PillTabList key={active ? 'tabs' : 'none'} className={vertical ? 'flex-col gap-0.5' : 'gap-1'}>
      {tabStrip}
    </PillTabList>
  ) : null;

  return (
    <div className={cx('flex h-full min-h-0', !vertical && 'flex-col')}>
      <div className={vertical
        ? 'flex w-11 shrink-0 flex-col border-e border-separator-border'
        : 'flex min-h-11 shrink-0 items-center gap-1 border-b border-separator-border px-2'}
      >
        {vertical ? (
          <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col items-center gap-0.5 py-1" surface="secondary">
            {tabList}
            {sshMode ? null : newTabDropdown}
          </ScrollArea>
        ) : (
          <div className="flex min-w-0 flex-1 items-center overflow-x-auto py-1">{tabList}</div>
        )}
        {vertical || sshMode ? null : newTabDropdown}
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {!active ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-body-medium text-text-tertiary">{sshMode ? t('ssh.workbenchEmpty') : t('workbench.noTabs')}</div>
        ) : null}
        {items.map((item) => (
          <div key={item.id} className={item.id === active?.id ? 'h-full' : 'hidden'}>
            {item.type === 'terminal' ? (
              <TerminalPane
                isActive={item.id === active?.id}
                shown={shown}
                session={session}
                terminalId={terminalIdForConversation(scopeKey, item.id)}
                workspaceTarget={workspaceTerminalTarget}
                sshHost={item.ssh?.host}
                sshBackendId={sshBackendId}
                autoConnect={!item.ssh || freshSshTabsRef.current.has(item.id)}
              />
            ) : null}
            {item.type === 'browser' && BrowserPane ? (
              <BrowserPane
                itemId={item.id}
                isActive={item.id === active?.id}
                workspacePath={session.activeWorkspace?.path}
                session={session}
                remote={item.remote}
                remoteBackendId={sshBackendId}
                refreshToken={previewRefreshById[item.id] ?? 0}
                target={item.type === tab && item.id === active?.id && target?.url && !item.target?.filePath ? target : item.target}
                onTargetChange={next => updateTabTarget(item.id, next)}
              />
            ) : null}
            {item.type === 'files' ? (
              <FilesPane
                session={session}
                remote={item.remote}
                remoteBackendId={sshBackendId}
                onRemoteRebind={next => updateRemoteBinding(item.id, next)}
                onOpenFile={(path, boundRemote) => openFileInWorkbench(path, boundRemote)}
              />
            ) : null}
            {item.type === 'file-preview' ? (
              <FilePreviewPane
                session={session}
                filePath={item.target?.filePath ?? ''}
                refreshToken={previewRefreshById[item.id] ?? 0}
                remote={item.remote}
                remoteBackendId={sshBackendId}
                onOpenFileLink={(path) => openFileInWorkbench(path)}
                onDirtyChange={(dirty) => {
                  if (dirty) dirtyPreviewIdsRef.current.add(item.id);
                  else dirtyPreviewIdsRef.current.delete(item.id);
                }}
              />
            ) : null}
            {item.type === 'git-diff' ? <GitDiffPane session={session} /> : null}
            {item.type === 'chat' ? (
              <SideChatPane
                session={session}
                conversationId={item.chat?.conversationId}
                visible={shown && item.id === active?.id}
                onPick={(conversationId) => showInChatTab(item.id, conversationId)}
                onNew={() => newChatInTab(item.id)}
                onClose={() => closeTab(item.id)}
              />
            ) : null}
            {item.type === 'ssh-exec' && item.sshExec ? <SshExecPane conversationId={item.sshExec.conversationId} runs={tabRuntimes[item.sshExec.conversationId]?.sshExecs ?? NO_SSH_EXECS} isActive={item.id === active?.id} /> : null}
            {item.type === 'subagents' && item.subagents ? <SubagentsPanel session={session} conversationId={item.subagents.conversationId} /> : null}
            {item.type === 'agent-calls' && item.agentCalls ? <AgentCallsPanel session={session} conversationId={item.agentCalls.conversationId} onOpenConversation={openInSideChat} /> : null}
            {item.type === 'agent-computer' && item.agentComputer ? <ComputerLivePane session={session} isActive={shown && item.id === active?.id} conversationId={item.agentComputer.conversationId} /> : null}
            {item.type === 'agent-browser' && item.agentBrowser ? <AgentBrowserLiveView session={session} isActive={shown && item.id === active?.id} conversationId={item.agentBrowser.conversationId} /> : null}
          </div>
        ))}
      </div>
      <ConfirmDialog
        isOpen={Boolean(confirmCloseId)}
        onOpenChange={(open) => { if (!open) setConfirmCloseId(''); }}
        title={t('xterm.closeRunningTitle')}
        description={t('xterm.closeRunningDescription')}
        confirmLabel={t('xterm.closeRunningConfirm')}
        cancelLabel={t('xterm.cancel')}
        tone="danger"
        onConfirm={() => {
          const id = confirmCloseId;
          setConfirmCloseId('');
          if (id) closeTab(id, true);
        }}
      />
    </div>
  );
}

const NO_SSH_EXECS: SshExecRun[] = [];

/** The Agent SSH tab icon carries the number of calls in its log view. */
function SshExecTabIcon({ conversationId, runs = NO_SSH_EXECS, className }: { conversationId: string; runs?: SshExecRun[]; className: string }) {
  const clear = useSshExecClear(conversationId);
  const count = useMemo(() => visibleSshExecs(runs, clear).length, [clear, runs]);
  return (
    <span className={cx('relative inline-flex', className)}>
      <IconTerminalWindowLine aria-hidden="true" className="size-4" />
      {count ? (
        <Badge color="primary" className="absolute -end-2.5 -top-2 min-w-4 px-0.5 text-caption-2-semibold tabular-nums">
          {count > 99 ? '99+' : count}
        </Badge>
      ) : null}
    </span>
  );
}

const NO_SUBAGENTS: SubagentRun[] = [];

const NO_AGENT_CALLS: AgentCallSession[] = [];

/** The Agent calls tab icon carries the number of running calls. */
function AgentCallsTabIcon({ calls = NO_AGENT_CALLS, className }: { calls?: AgentCallSession[]; className: string }) {
  const count = calls.filter(call => isActiveAgentCallStatus(call.status)).length;
  return (
    <span className={cx('relative inline-flex', className)}>
      <IconTeamLine aria-hidden="true" className="size-4" />
      {count ? (
        <Badge color="primary" className="absolute -end-2.5 -top-2 min-w-4 px-0.5 text-caption-2-semibold tabular-nums">
          {count > 99 ? '99+' : count}
        </Badge>
      ) : null}
    </span>
  );
}

/** The Subagents tab icon carries the number of queued or running subagents. */
function SubagentsTabIcon({ runs = NO_SUBAGENTS, className }: { runs?: SubagentRun[]; className: string }) {
  const count = runs.filter(run => run.status === 'running' || run.status === 'queued').length;
  return (
    <span className={cx('relative inline-flex', className)}>
      <IconRobot2Line aria-hidden="true" className="size-4" />
      {count ? (
        <Badge color="primary" className="absolute -end-2.5 -top-2 min-w-4 px-0.5 text-caption-2-semibold tabular-nums">
          {count > 99 ? '99+' : count}
        </Badge>
      ) : null}
    </span>
  );
}

/** A terminal tab's icon, with a dot while output arrives or when a command
 * finished out of sight. */
function TerminalTabIcon({ terminalId, icon: Icon, className }: { terminalId: string; icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>; className: string }) {
  const activity = useTerminalActivity(terminalId);
  const dot = activity.attention ? 'bg-accent-500' : activity.printing ? 'bg-state-success-base' : '';
  return (
    <span className={cx('relative inline-flex', className)}>
      <Icon aria-hidden="true" className="size-4" />
      {dot ? <span aria-hidden className={cx('absolute -end-1 -top-1 size-2 rounded-full ring-2 ring-background-primary-default', dot)} /> : null}
    </span>
  );
}

/** A terminal tab's tooltip: the title the shell or program set, else `fallback`. */
function TerminalTabTitle({ terminalId, fallback }: { terminalId: string; fallback: string }) {
  const activity = useTerminalActivity(terminalId);
  return <>{activity.title ? `${activity.title} — ${fallback}` : fallback}</>;
}
