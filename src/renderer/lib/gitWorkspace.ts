import { buildHttpUrl, type ConnectionSettings } from '@todex/protocol/todex';
import { backendFetch } from '../session/helpers';
import { invalidateGitReadCache } from '../session/gitReadCache';
import { t } from '../i18n';
import { gitOperationOutput, isGitDiffPathRequired, isUncertainGitOutcome } from './gitErrors';

export interface GitWorkspaceBranch {
  name: string;
  current: boolean;
  remote: boolean;
  worktreePath?: string;
}

export interface GitWorktree {
  path: string;
  branch: string | null;
  current: boolean;
  main: boolean;
  locked: boolean;
  dirty: boolean;
  accessible: boolean;
}

export interface GitWorkspaceSnapshot {
  repositoryPath: string;
  initialized: boolean;
  currentBranch: string | null;
  branches: GitWorkspaceBranch[];
  worktrees: GitWorktree[];
  dirty: boolean;
}

export type GitPullRequestMethod = 'merge' | 'squash' | 'rebase';

export type GitWorkspaceOperation =
  | { action: 'init' | 'push' }
  | { action: 'create-pr'; title: string; body: string; baseBranch: string; repository: string; draft: boolean }
  | { action: 'close-pr' | 'reopen-pr' | 'draft-pr' | 'ready-pr' | 'disable-pr-auto-merge' }
  | { action: 'merge-pr'; method: GitPullRequestMethod; headSha: string }
  | { action: 'enable-pr-auto-merge'; method: GitPullRequestMethod }
  | { action: 'create-branch'; branchName: string; startPoint?: string }
  | { action: 'switch-branch'; branchName: string }
  | { action: 'create-worktree'; path: string; branchName: string; startPoint?: string }
  | { action: 'remove-worktree'; path: string };

export interface GitWorkspaceOperationResult {
  repositoryPath: string;
  action: GitWorkspaceOperation['action'];
  output: string;
}

export class GitWorkspaceError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly unknownOutcome: boolean;

  constructor(message: string, details: { status?: number; code?: string; unknownOutcome?: boolean } = {}) {
    super(message);
    this.name = 'GitWorkspaceError';
    this.status = details.status;
    this.code = details.code;
    this.unknownOutcome = details.unknownOutcome ?? false;
  }
}

/** `pathname` relative to the server URL: the transport adds the server's
 * own path (a proxied `https://host/backend/<id>`) itself. */
function apiPath(serverUrl: string, pathname: string): string {
  const base = new URL(buildHttpUrl(serverUrl, '/')).pathname.replace(/\/+$/, '');
  return base && pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
}

async function request<T>(settings: ConnectionSettings, url: string, operation?: GitWorkspaceOperation,
  workspacePath?: string, externalSignal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abort();
  else externalSignal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), operation ? 120_000 : 15_000);
  try {
    const parsedUrl = new URL(url);
    const response = await backendFetch(settings, {
      method: operation ? 'POST' : 'GET',
      path: apiPath(settings.serverUrl, parsedUrl.pathname),
      query: parsedUrl.search,
      headers: operation ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
      body: operation ? JSON.stringify({ workspacePath, operation }) : undefined,
      signal: controller.signal,
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const data = body && typeof body === 'object' ? body as Record<string, unknown> : {};
      const code = typeof data.code === 'string' ? data.code : undefined;
      throw new GitWorkspaceError(typeof data.message === 'string' ? data.message : t('git.requestFailed', { status: response.status }), {
        status: response.status, code,
        unknownOutcome: Boolean(operation && isUncertainGitOutcome({ status: response.status, code, unknownOutcome: data.unknownOutcome === true })),
      });
    }
    if (!body || typeof body !== 'object') {
      throw new GitWorkspaceError(t('git.invalidResult'), { status: response.status, unknownOutcome: Boolean(operation) });
    }
    return body as T;
  } catch (error) {
    if (error instanceof GitWorkspaceError) throw error;
    throw new GitWorkspaceError(controller.signal.aborted ? t('git.requestAborted') : error instanceof Error ? error.message : t('git.requestConnFailed'), {
      code: controller.signal.aborted ? 'REQUEST_ABORTED' : 'NETWORK_ERROR', unknownOutcome: Boolean(operation),
    });
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abort);
  }
}

export function readGitWorkspace(settings: ConnectionSettings, workspacePath: string, signal?: AbortSignal): Promise<GitWorkspaceSnapshot> {
  const url = new URL(buildHttpUrl(settings.serverUrl, '/v2/git/workspace'));
  url.searchParams.set('workspacePath', workspacePath);
  return request(settings, url.toString(), undefined, undefined, signal);
}

export async function runGitWorkspaceOperation(settings: ConnectionSettings, workspacePath: string,
  operation: GitWorkspaceOperation): Promise<GitWorkspaceOperationResult> {
  try {
    const result = await request<GitWorkspaceOperationResult>(settings, buildHttpUrl(settings.serverUrl, '/v2/git/operation'), operation, workspacePath);
    // No output (or an old backend's placeholder) reads as the UI's own "done".
    return { ...result, output: gitOperationOutput(result.output) };
  } finally {
    // Any Git mutation (including uncertain outcomes) may have changed refs,
    // working-tree status, commits, worktrees, or PR state.
    invalidateGitReadCache(settings, workspacePath);
  }
}

export interface GitPullRequest {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged' | string;
  draft: boolean;
  headRef: string;
  baseRef: string;
  headSha: string;
  mergeable: 'mergeable' | 'unmergeable' | 'unknown' | string;
  mergeState: string;
  autoMergeMethod?: string;
  reviews: { approved: number; changesRequested: number; commented: number };
  checks: { passing: number; failing: number; pending: number };
}

export interface GitPullRequestSnapshot {
  repositoryPath: string;
  initialized: boolean;
  branch: string;
  pullRequest: GitPullRequest | null;
}

// PR links open in the system browser (desktop routes target=_blank to shell.openExternal),
// so only hand over http(s) URLs.
export function externalHttpUrl(url: string | undefined) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function readGitPullRequest(settings: ConnectionSettings, workspacePath: string, signal?: AbortSignal): Promise<GitPullRequestSnapshot> {
  const url = new URL(buildHttpUrl(settings.serverUrl, '/v2/git/pull-request'));
  url.searchParams.set('workspacePath', workspacePath);
  return request(settings, url.toString(), undefined, undefined, signal);
}

export interface GitStatusSummary {
  repositoryPath: string;
  initialized: boolean;
  branch: string | null;
  worktreeKind: 'main' | 'linked' | null;
  changedFiles: number;
  additions: number;
  deletions: number;
  statsTruncated: boolean;
  /** Absent when the backend predates upstream reporting. */
  upstream?: string | null;
  ahead?: number | null;
  behind?: number | null;
}

export interface GitLogCommit {
  sha: string;
  subject: string;
  authorName: string;
  /** Unix seconds. */
  authoredAt: number;
  /** null: no remote to compare with, or too many unpushed commits to tell. */
  pushed: boolean | null;
}

export interface GitLogPage {
  repositoryPath: string;
  initialized: boolean;
  commits: GitLogCommit[];
  hasMore: boolean;
}

export interface GitRepositoryFile {
  path: string;
  status: string;
  additions?: number;
  deletions?: number;
}

export interface GitRepositoryItem {
  path: string;
  name: string;
  branch: string;
  files: GitRepositoryFile[];
  additions: number;
  deletions: number;
  ahead?: number;
  initialEligible: boolean;
  error?: string;
  filesTruncated?: boolean;
}

export interface GitScanResult {
  repositories: GitRepositoryItem[];
}

const GIT_POLL_MAX_BACKOFF_MS = 5 * 60_000;

/**
 * Delay before the next background git read. Failures back off exponentially
 * (up to five minutes) so a deterministic error such as an oversized workspace
 * is not re-requested every few seconds; one success restores the base rate.
 */
export function gitPollDelayMs(thinking: boolean, consecutiveFailures: number): number {
  const base = thinking ? 5_000 : 30_000;
  return Math.min(base * 2 ** consecutiveFailures, GIT_POLL_MAX_BACKOFF_MS);
}

export function readGitScan(settings: ConnectionSettings, workspacePath: string, signal?: AbortSignal): Promise<GitScanResult> {
  const url = new URL(buildHttpUrl(settings.serverUrl, '/v2/git/scan'));
  url.searchParams.set('workspacePath', workspacePath);
  return request(settings, url.toString(), undefined, undefined, signal);
}

export function readGitLog(settings: ConnectionSettings, workspacePath: string, skip: number, limit: number,
  signal?: AbortSignal): Promise<GitLogPage> {
  const url = new URL(buildHttpUrl(settings.serverUrl, '/v2/git/log'));
  url.searchParams.set('workspacePath', workspacePath);
  url.searchParams.set('skip', String(skip));
  url.searchParams.set('limit', String(limit));
  return request(settings, url.toString(), undefined, undefined, signal);
}

export function readGitStatus(settings: ConnectionSettings, workspacePath: string, signal?: AbortSignal): Promise<GitStatusSummary> {
  const url = new URL(buildHttpUrl(settings.serverUrl, '/v2/git/status'));
  url.searchParams.set('workspacePath', workspacePath);
  return request(settings, url.toString(), undefined, undefined, signal);
}

/** Whole-repo working-tree diff: tracked and untracked changes against the
 * upstream merge-base (`upstream`), else `HEAD`, else the empty tree. */
export interface GitWorkingTreeDiff {
  repositoryPath: string;
  path: string;
  diff: string;
  truncated: boolean;
  untracked: boolean;
  base?: string;
  baseRef?: 'upstream' | 'head' | 'empty';
}

/** Reads the whole working-tree diff (`GET /v2/git/diff` without `path`).
 * A backend that predates it rejects the request; see `gitDiffUnsupported`. */
export function readGitWorkingTreeDiff(settings: ConnectionSettings, workspacePath: string, signal?: AbortSignal): Promise<GitWorkingTreeDiff> {
  const url = new URL(buildHttpUrl(settings.serverUrl, '/v2/git/diff'));
  url.searchParams.set('workspacePath', workspacePath);
  return request(settings, url.toString(), undefined, undefined, signal);
}

/** The backend is too old for the whole-repo diff (it requires `path`). */
export function gitDiffUnsupported(error: unknown): boolean {
  return error instanceof GitWorkspaceError
    && isGitDiffPathRequired({ status: error.status, code: error.code, message: error.message });
}

export type GitHubListKind = 'pull-requests' | 'issues' | 'runs';
export type GitHubListState = 'open' | 'closed' | 'all';

export interface GitHubLabel {
  name: string;
  /** Six hex digits without `#`; empty when GitHub sent none. */
  color: string;
}

export interface GitHubPullRequestItem {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged' | string;
  draft: boolean;
  author: string;
  headRef: string;
  baseRef: string;
  updatedAt: string;
  comments: number;
  labels: GitHubLabel[];
  reviewDecision?: 'approved' | 'changes_requested' | 'review_required' | string;
  checks?: 'success' | 'failure' | 'pending' | 'error' | 'expected' | string;
}

export interface GitHubIssueItem {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | string;
  stateReason?: 'completed' | 'not_planned' | 'reopened' | 'duplicate' | string;
  author: string;
  updatedAt: string;
  comments: number;
  labels: GitHubLabel[];
}

export interface GitHubRunItem {
  id: number;
  runNumber: number;
  workflow: string;
  title: string;
  event: string;
  branch: string;
  headSha: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending' | string;
  conclusion?: 'success' | 'failure' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required' | 'neutral' | 'stale' | string;
  url: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
}

export type GitHubListItem<K extends GitHubListKind> = K extends 'pull-requests' ? GitHubPullRequestItem
  : K extends 'issues' ? GitHubIssueItem : GitHubRunItem;

export interface GitHubListPage<K extends GitHubListKind> {
  repositoryPath: string;
  initialized: boolean;
  /** `host/owner/repo`; empty when the folder is not a repository. */
  repository: string;
  branch: string;
  items: GitHubListItem<K>[];
  nextCursor?: string;
}

export type GitHubListFilter = { state?: GitHubListState; branch?: string; headSha?: string; cursor?: string };

/** One page of the repository's PRs, issues or Actions runs (GET /v2/git/{kind}). */
export function readGitHubList<K extends GitHubListKind>(settings: ConnectionSettings, workspacePath: string, kind: K,
  filter: GitHubListFilter = {}, signal?: AbortSignal): Promise<GitHubListPage<K>> {
  const url = new URL(buildHttpUrl(settings.serverUrl, `/v2/git/${kind}`));
  url.searchParams.set('workspacePath', workspacePath);
  for (const [key, value] of Object.entries(filter)) if (value) url.searchParams.set(key, value);
  return request(settings, url.toString(), undefined, undefined, signal);
}
