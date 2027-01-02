import type { ConnectionSettings, WorkspaceRecord } from '@todex/protocol/todex';
import { prepareWorkspaceSyncPayload } from '@todex/protocol/todex';
import { isLoopbackUrl } from '@todex/protocol/mobileParity';
import type { BackendDeployment } from '@todex/protocol/pathMapping';
import { platform } from '../../platform';
import { isBrowserPreviewFile } from '../../lib/filePreviewPolicy';
import { t } from '../../i18n';
import { backendFetch, readBackendError, type BackendTransportProfile } from '../connection/connectionHelpers';
import { stringFromUnknown, type ConversationRecord } from '../conversation/conversationHelpers';

/** A failed workspace directory request, keeping the backend's error code. */
export class WorkspaceDirectoryError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'WorkspaceDirectoryError';
    this.code = code;
  }
}

/** Whether a workspace path failure on this backend means the folder is not
 * mounted into its container: outside the workspace roots, or missing there
 * (an unmounted host folder usually does not exist in the container). */
export function isUnmountedPathError(deployment: BackendDeployment | undefined, error: unknown): boolean {
  return deployment === 'container'
    && error instanceof WorkspaceDirectoryError
    && (error.code === 'WORKSPACE_PATH_OUTSIDE_ROOT' || error.code === 'WORKSPACE_PATH_NOT_FOUND');
}

/** `todexc mount add <path>`. Paths with anything but plain characters
 * (spaces, Windows backslashes) are single-quoted, which POSIX shells and
 * PowerShell both read literally. */
export function containerMountCommand(path: string): string {
  const quoted = /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
  return `todexc mount add ${quoted}`;
}

export type WorkspaceDirectoryEntry = {
  name: string;
  path: string;
  kind: 'directory';
};

export type WorkspaceDirectorySnapshot = {
  root: string;
  roots: string[];
  current: string;
  parent: string | null;
  entries: WorkspaceDirectoryEntry[];
};

export type GitDiffState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  diff: string;
  /** Commit the diff is against (the upstream merge-base, else HEAD). */
  sha: string;
  error: string;
  updatedAt: number;
  /** What `sha` is: the upstream merge-base, HEAD, or the empty tree. */
  baseRef?: 'upstream' | 'head' | 'empty';
  /** The backend cut the diff at its size limit. */
  truncated?: boolean;
};

/** Built-in "None" workspace. Each of its conversations works in a folder the
 * backend creates under `scratch_workspace_root`; the record's own path is
 * that root (used for discovery before the first message). It is never
 * synced to the backend workspace list and cannot be edited or removed. */
export const NONE_WORKSPACE_ID = 'workspace-none';

export function isNoneWorkspaceId(workspaceId: string | null | undefined): boolean {
  return workspaceId === NONE_WORKSPACE_ID;
}

/** The sidebar lists None once per backend; each row's id names its backend. */
export function noneWorkspaceRowId(backendId: string): string {
  return `${NONE_WORKSPACE_ID}@${backendId}`;
}

/** Backend of a per-backend None row id, or null for any other id. */
export function noneWorkspaceRowBackendId(rowId: string): string | null {
  return rowId.startsWith(`${NONE_WORKSPACE_ID}@`) ? rowId.slice(NONE_WORKSPACE_ID.length + 1) : null;
}

export function createNoneWorkspace(
  settings: Pick<ConnectionSettings, 'tenantId' | 'defaultModel' | 'approvalPolicy' | 'sandboxMode'>,
): WorkspaceRecord {
  return {
    id: NONE_WORKSPACE_ID,
    name: t('sidebar.noWorkspace'),
    path: '',
    backendConnectionId: null,
    sessionId: createSessionId('none'),
    tenantId: settings.tenantId,
    threadId: '',
    model: settings.defaultModel,
    reasoningEffort: null,
    approvalPolicy: settings.approvalPolicy,
    approvalsReviewer: null,
    sandboxMode: settings.sandboxMode,
    serviceTier: null,
    permissionProfile: null,
    personality: null,
    localAdapterState: 'idle',
    createdAt: 0,
    updatedAt: 0,
  };
}

/** `workspaces` with exactly one None record, kept last so the default
 * selection stays on a real workspace. Its name follows the current locale. */
export function withNoneWorkspace(workspaces: WorkspaceRecord[], fallback: () => WorkspaceRecord): WorkspaceRecord[] {
  const none = workspaces.find((workspace) => isNoneWorkspaceId(workspace.id));
  const rest = workspaces.filter((workspace) => !isNoneWorkspaceId(workspace.id));
  return [...rest, none ? { ...none, name: t('sidebar.noWorkspace'), backendConnectionId: null, pathMissing: undefined } : fallback()];
}

/** The workspace a conversation actually runs in: a None conversation that
 * already has its backend folder uses that folder as the path. */
export function workspaceForConversation(workspace: WorkspaceRecord, conversation: ConversationRecord | null | undefined): WorkspaceRecord {
  return isNoneWorkspaceId(workspace.id) && conversation?.workspacePath
    ? { ...workspace, path: conversation.workspacePath }
    : workspace;
}

/** Like workspaceForConversation, but a None conversation without its folder
 * yet has no files of its own: undefined instead of the scratch root. */
export function filesWorkspaceForConversation(
  workspace: WorkspaceRecord | undefined,
  conversation: ConversationRecord | null | undefined,
): WorkspaceRecord | undefined {
  if (!workspace) return undefined;
  if (isNoneWorkspaceId(workspace.id) && !conversation?.workspacePath) return undefined;
  return workspaceForConversation(workspace, conversation);
}

export type WorkspaceLinkTarget =
  | { kind: 'browser-url'; url: string }
  | { kind: 'browser-file'; filePath: string }
  | { kind: 'file'; filePath: string }
  | null;

function normalizeWorkspacePath(path: string): string {
  const prefix = path.startsWith('/') ? '/' : '';
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const normalized: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      normalized.pop();
    } else {
      normalized.push(part);
    }
  }
  return `${prefix}${normalized.join('/')}` || prefix || '.';
}

/** The absolute path of a `file:` URL, without its `#L10-L20` fragment; null
 * for another host's file or a malformed escape. */
function fileUrlPath(url: URL): string | null {
  if (url.host) return null;
  try {
    // Windows drives: `file:///C:/x` has the pathname `/C:/x`.
    return decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:\/)/, '');
  } catch {
    return null;
  }
}

export function workspaceLinkTarget(href: string | undefined, workspacePath: string | undefined): WorkspaceLinkTarget {
  if (!href?.trim()) return null;
  const raw = href.trim();
  try {
    const parsed = new URL(raw);
    // Only loopback pages load in the Workbench browser tab; other http(s)
    // links (and every link where the host has no browser tab) open outside.
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && platform.preview && isLoopbackUrl(parsed)) {
      return { kind: 'browser-url', url: parsed.toString() };
    }
    if (parsed.protocol === 'file:') {
      // Agents (agy) link files by absolute URL, also in sibling repositories;
      // the backend decides which roots it reads.
      const filePath = fileUrlPath(parsed);
      if (!filePath) return null;
      if (platform.preview && isBrowserPreviewFile(filePath)) {
        return { kind: 'browser-file', filePath };
      }
      return { kind: 'file', filePath };
    }
    return null;
  } catch {
    // Relative and absolute workspace paths are handled below.
  }
  if (!workspacePath) return null;
  const pathPart = raw.split(/[?#]/, 1)[0];
  if (!pathPart) return null;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    return null;
  }
  const root = normalizeWorkspacePath(workspacePath).replace(/\/$/, '');
  const candidate = normalizeWorkspacePath(decodedPath.startsWith('/') ? decodedPath : `${root}/${decodedPath}`);
  if (candidate !== root && !candidate.startsWith(`${root}/`)) return null;
  if (platform.preview && isBrowserPreviewFile(candidate)) {
    return { kind: 'browser-file', filePath: candidate };
  }
  return { kind: 'file', filePath: candidate };
}

export function workspaceDisplayName(workspace: Pick<WorkspaceRecord, 'name' | 'path'>): string {
  const name = workspace.name.trim();
  if (name && !/[\\/]/.test(name)) {
    return name;
  }
  const normalizedPath = workspace.path.replace(/[\\/]+$/, '');
  return normalizedPath.split(/[\\/]/).pop() || name || workspace.path;
}

export type WorkspaceEntry = {
  name: string;
  path: string;
  kind: 'directory' | 'file';
};

/** Mirrors the backend's MAX_WORKSPACE_TEXT_BYTES compare-and-save limit. */
export const WORKSPACE_FILE_MAX_TEXT_BYTES = 1024 * 1024;

/** git-style conflict marker document for the manual merge flow, matching the
 * mobile client's `<<<<<<< local … ======= … >>>>>>> remote` splice. */
export function buildConflictMergeDocument(local: string, remote: string, localLabel: string, remoteLabel: string): string {
  return [`<<<<<<< ${localLabel}`, local, '=======', remote, `>>>>>>> ${remoteLabel}`].join('\n');
}

/** A merged document can only be adopted once every marker line is removed. */
export function conflictMarkersRemain(text: string): boolean {
  return text.split('\n').some((line) => line.startsWith('<<<<<<<') || line.startsWith('>>>>>>>') || line.trim() === '=======');
}

export function workspaceSyncPayloadEquals(left: WorkspaceRecord[], right: WorkspaceRecord[]): boolean {
  return JSON.stringify(prepareWorkspaceSyncPayload(left)) === JSON.stringify(prepareWorkspaceSyncPayload(right));
}

export function sanitizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function createSessionId(name: string): string {
  const slug = sanitizeSlug(name) || 'workspace';
  return `cdxs_${slug}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function parseWorkspaceDirectorySnapshot(value: unknown): WorkspaceDirectorySnapshot {
  const root = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const entries = Array.isArray(root.entries)
    ? root.entries
        .map((entry): WorkspaceDirectoryEntry | null => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return null;
          }
          const record = entry as Record<string, unknown>;
          const name = stringFromUnknown(record.name).trim();
          const path = stringFromUnknown(record.path).trim();
          const kind = stringFromUnknown(record.kind);
          if (!name || !path || kind !== 'directory') {
            return null;
          }
          return { name, path, kind: 'directory' };
        })
        .filter((entry): entry is WorkspaceDirectoryEntry => Boolean(entry))
    : [];
  const parent = stringFromUnknown(root.parent).trim();
  const roots = Array.isArray(root.roots)
    ? root.roots.map((item) => stringFromUnknown(item).trim()).filter(Boolean)
    : [];
  return {
    root: stringFromUnknown(root.root).trim(),
    roots,
    current: stringFromUnknown(root.current).trim(),
    parent: parent || null,
    entries,
  };
}

export async function fetchWorkspaceDirectorySnapshot(
  settings: ConnectionSettings,
  path?: string,
): Promise<WorkspaceDirectorySnapshot> {
  const response = await backendFetch(settings, {
    method: 'GET',
    path: '/v2/workspace/directories',
    query: path ? { path } : undefined,
    headers: { accept: 'application/json' },
  });
  return readWorkspaceDirectoryResponse(response, 'workspace.dirReadFailed');
}

/** Creates `name` directly under `parent` on the backend and returns the new folder's listing. */
export async function createWorkspaceDirectory(
  settings: ConnectionSettings,
  parent: string,
  name: string,
): Promise<WorkspaceDirectorySnapshot> {
  const response = await backendFetch(settings, {
    method: 'POST',
    path: '/v2/workspace/directories',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ parent, name }),
  });
  // Older backends only route GET here; 404 means the parent is missing.
  if (response.status === 405) {
    throw new Error(t('workspace.dirCreateUnsupported'));
  }
  return readWorkspaceDirectoryResponse(response, 'workspace.dirCreateFailed');
}

async function readWorkspaceDirectoryResponse(
  response: Response,
  failureKey: 'workspace.dirReadFailed' | 'workspace.dirCreateFailed',
): Promise<WorkspaceDirectorySnapshot> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const record = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const message = stringFromUnknown(record.message);
    throw new WorkspaceDirectoryError(message || t(failureKey, { status: response.status }), stringFromUnknown(record.code));
  }
  const snapshot = parseWorkspaceDirectorySnapshot(body);
  if (!snapshot.current) {
    throw new Error(t('workspace.noCurrentDir'));
  }
  return snapshot;
}
