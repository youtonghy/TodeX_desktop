import type { ComponentType, ReactNode } from 'react';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import {
  IconArrowDownSLine, IconCheckboxCircleLine, IconCloseCircleFill, IconErrorWarningLine, IconExternalLinkLine,
  IconFocus3Line, IconGitMergeLine, IconGitPullRequestLine, IconPlayCircleLine, IconRefreshLine, IconStopCircleLine,
  IconTimeLine,
} from '@/components/foundations/icons/icons';
import { EmptyState } from '@/components/ui/empty-state';
import { IconAction } from '@/components/ui/icon-action';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner, SpinnerIcon } from '@/components/ui/spinner';
import { cx } from '@/utils/cx';
import {
  externalHttpUrl, type GitHubIssueItem, type GitHubListKind, type GitHubListState, type GitHubPullRequestItem,
  type GitHubRunItem,
} from '../lib/gitWorkspace';
import { relativeTime } from '../lib/relativeTime';
import type { GitHubList } from '../session/useGitHubList';
import { useT, type MessageKey } from '../i18n';

type IconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
type ChipColor = 'neutral' | 'blue' | 'lime' | 'yellow' | 'rose';

/** Small chip with an optional leading glyph. */
function Tag({ color = 'neutral', children }: { color?: ChipColor; children: ReactNode }) {
  return <Chip variant="caption" color={color} className="gap-1 px-1.5 py-0.5">{children}</Chip>;
}

function when(at: string) {
  const time = Date.parse(at);
  return Number.isFinite(time) ? relativeTime(time) : '';
}

/** "4m 12s" between two ISO times; empty when either is missing. */
function duration(from: string | undefined, to: string) {
  const ms = Date.parse(to) - Date.parse(from ?? '');
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return `${hours}h ${minutes}m`;
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/**
 * One list row: the title is the link (stretched over the row, so the whole
 * row opens the item in the browser) and `action` sits above it.
 */
function Row({ icon: Icon, iconClassName, iconLabel, title, url, number, meta, tags, action }: {
  icon: IconComponent; iconClassName: string; iconLabel: string; title: string; url: string; number?: number;
  meta: ReactNode; tags?: ReactNode; action?: ReactNode;
}) {
  const t = useT();
  const href = externalHttpUrl(url);
  return <li className={cx('group relative flex items-start gap-3 rounded-2lg px-3 py-2.5 transition-colors duration-150 ease',
    href && 'hover:bg-background-secondary-hover has-[a:focus-visible]:bg-background-secondary-hover')}>
    <Icon aria-hidden className={cx('mt-0.5 size-4 shrink-0', iconClassName)} />
    <span className="sr-only">{iconLabel}</span>
    <div className="min-w-0 flex-1 space-y-1">
      <p className="flex min-w-0 items-baseline gap-1.5 text-body-medium text-text-primary">
        {href ? <a href={href} target="_blank" rel="noopener noreferrer" title={t('git.openInBrowser')}
          className="min-w-0 truncate rounded-sm text-text-primary no-underline outline-none after:absolute after:inset-0 after:rounded-2lg focus-visible:ring-2 focus-visible:ring-border-focus-ring">
          {title}
        </a> : <span className="min-w-0 truncate">{title}</span>}
        {number !== undefined ? <span className="shrink-0 font-mono text-caption-1-regular text-text-tertiary">#{number}</span> : null}
        {href ? <IconExternalLinkLine aria-hidden className="size-3.5 shrink-0 self-center text-foreground-icon-tertiary opacity-0 transition-opacity duration-150 group-hover:opacity-100" /> : null}
      </p>
      <p className="truncate text-caption-1-regular text-text-secondary">{meta}</p>
      {tags ? <div className="flex flex-wrap gap-1.5">{tags}</div> : null}
    </div>
    {action ? <div className="relative z-10 shrink-0 self-center">{action}</div> : null}
  </li>;
}

function prVisual(pr: GitHubPullRequestItem): { icon: IconComponent; className: string; label: MessageKey } {
  if (pr.state === 'merged') return { icon: IconGitMergeLine, className: 'text-text-accent', label: 'git.prStateMerged' };
  if (pr.state === 'closed') return { icon: IconGitPullRequestLine, className: 'text-foreground-icon-error', label: 'git.prStateClosed' };
  if (pr.draft) return { icon: IconGitPullRequestLine, className: 'text-foreground-icon-tertiary', label: 'git.draft' };
  return { icon: IconGitPullRequestLine, className: 'text-status-lime-text', label: 'git.prStateOpen' };
}

function PullRequestRow({ pr, current }: { pr: GitHubPullRequestItem; current: boolean }) {
  const t = useT();
  const visual = prVisual(pr);
  const checks = pr.checks === 'success' ? <Tag color="lime">{t('git.checksSuccess')}</Tag>
    : pr.checks === 'failure' || pr.checks === 'error' ? <Tag color="rose">{t('git.checksFailure')}</Tag>
    : pr.checks === 'pending' || pr.checks === 'expected' ? <Tag color="yellow">{t('git.checksRunning')}</Tag> : null;
  const review = pr.reviewDecision === 'approved' ? <Tag color="lime">{t('git.reviewApproved')}</Tag>
    : pr.reviewDecision === 'changes_requested' ? <Tag color="rose">{t('git.reviewChangesRequested')}</Tag>
    : pr.reviewDecision === 'review_required' && pr.state === 'open' ? <Tag>{t('git.reviewRequired')}</Tag> : null;
  const meta = [pr.author, when(pr.updatedAt), `${pr.headRef} → ${pr.baseRef}`].filter(Boolean).join(' · ');
  return <Row icon={visual.icon} iconClassName={visual.className} iconLabel={t(visual.label)} title={pr.title} url={pr.url}
    number={pr.number} meta={meta} tags={<>
      {current ? <Tag color="blue">{t('git.currentBranch')}</Tag> : null}
      {pr.draft && pr.state === 'open' ? <Tag>{t('git.draft')}</Tag> : null}
      {review}{checks}
      {pr.comments ? <Tag>{t('git.commentCount', { count: pr.comments })}</Tag> : null}
      {pr.labels.map(label => <Tag key={label.name}>{label.name}</Tag>)}
    </>} />;
}

function IssueRow({ issue, onAgent, agentDisabled }: { issue: GitHubIssueItem; onAgent?: () => void; agentDisabled: boolean }) {
  const t = useT();
  const visual = issue.state === 'open'
    ? { icon: IconFocus3Line, className: 'text-status-lime-text', label: 'git.issueStateOpen' as const }
    : issue.stateReason === 'not_planned' || issue.stateReason === 'duplicate'
      ? { icon: IconStopCircleLine, className: 'text-foreground-icon-tertiary', label: 'git.issueStateNotPlanned' as const }
      : { icon: IconCheckboxCircleLine, className: 'text-text-accent', label: 'git.issueStateCompleted' as const };
  const meta = [issue.author, when(issue.updatedAt), issue.comments ? t('git.commentCount', { count: issue.comments }) : '']
    .filter(Boolean).join(' · ');
  return <Row icon={visual.icon} iconClassName={visual.className} iconLabel={t(visual.label)} title={issue.title} url={issue.url}
    number={issue.number} meta={meta}
    tags={issue.labels.length ? issue.labels.map(label => <Tag key={label.name}>{label.name}</Tag>) : undefined}
    action={issue.state === 'open' && onAgent
      ? <Button size="small" variant="secondary" disabled={agentDisabled} onClick={onAgent}>{t('git.handIssueToAgent')}</Button>
      : undefined} />;
}

/** Failed conclusions that the Agent can be asked to fix. */
export function runFailed(run: Pick<GitHubRunItem, 'status' | 'conclusion'>) {
  return run.status === 'completed' && ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion ?? '');
}

function runVisual(run: GitHubRunItem): { icon: IconComponent; className: string; label: MessageKey } {
  if (run.status !== 'completed') {
    return run.status === 'in_progress'
      ? { icon: SpinnerIcon, className: 'text-status-yellow-text', label: 'git.runInProgress' }
      : { icon: IconTimeLine, className: 'text-status-yellow-text', label: 'git.runQueued' };
  }
  switch (run.conclusion) {
    case 'success': return { icon: IconCheckboxCircleLine, className: 'text-status-lime-text', label: 'git.runSuccess' };
    case 'cancelled': return { icon: IconStopCircleLine, className: 'text-foreground-icon-tertiary', label: 'git.runCancelled' };
    case 'skipped': case 'neutral': case 'stale': return { icon: IconStopCircleLine, className: 'text-foreground-icon-tertiary', label: 'git.runSkipped' };
    case 'action_required': return { icon: IconErrorWarningLine, className: 'text-status-yellow-text', label: 'git.runActionRequired' };
    case 'timed_out': return { icon: IconCloseCircleFill, className: 'text-foreground-icon-error', label: 'git.runTimedOut' };
    default: return { icon: IconCloseCircleFill, className: 'text-foreground-icon-error', label: 'git.runFailure' };
  }
}

function RunRow({ run, onAgent, agentDisabled }: { run: GitHubRunItem; onAgent?: () => void; agentDisabled: boolean }) {
  const t = useT();
  const visual = runVisual(run);
  const meta = [`${run.workflow} #${run.runNumber}`, run.event, run.branch, run.headSha.slice(0, 7),
    run.status === 'completed' ? duration(run.startedAt, run.updatedAt) : '', when(run.createdAt)].filter(Boolean).join(' · ');
  return <Row icon={visual.icon} iconClassName={visual.className} iconLabel={t(visual.label)} title={run.title || run.workflow}
    url={run.url} meta={meta}
    action={runFailed(run) && onAgent
      ? <Button size="small" variant="secondary" disabled={agentDisabled} onClick={onAgent}>{t('git.fixRunWithAgent')}</Button>
      : undefined} />;
}

const emptyKeys: Record<GitHubListKind, MessageKey> = { 'pull-requests': 'git.emptyPrs', issues: 'git.emptyIssues', runs: 'git.emptyRuns' };
const emptyIcons: Record<GitHubListKind, IconComponent> = { 'pull-requests': IconGitPullRequestLine, issues: IconFocus3Line, runs: IconPlayCircleLine };

/** Toolbar, states and paging around one GitHub list. */
function ListShell<K extends GitHubListKind>({ kind, list, filter, emptyTitle, children }: {
  kind: K; list: GitHubList<K>; filter: ReactNode; emptyTitle?: string; children: ReactNode;
}) {
  const t = useT();
  const repository = list.repository.replace(/^github\.com\//, '');
  let body: ReactNode;
  if (list.unsupported) {
    body = <EmptyState icon={IconErrorWarningLine} title={t('git.listUnsupportedTitle')} description={t('git.listUnsupportedHint')} />;
  } else if (list.initialized === false) {
    body = <EmptyState icon={emptyIcons[kind]} title={t('git.notRepoTitle')} description={t('git.notRepoHint')} />;
  } else if (list.error && !list.items.length) {
    body = <EmptyState icon={IconErrorWarningLine} title={t('git.listErrorTitle')}
      description={<span className="break-all">{list.error}</span>}>
      <Button size="small" variant="secondary" leadingIcon={IconRefreshLine} onClick={list.refresh}>{t('git.retry')}</Button>
    </EmptyState>;
  } else if (list.loading && !list.items.length) {
    body = <div className="flex min-h-40 items-center justify-center py-8"><Spinner size="sm" /></div>;
  } else if (!list.items.length) {
    body = <EmptyState icon={emptyIcons[kind]} title={emptyTitle ?? t(emptyKeys[kind])} />;
  } else {
    body = <>
      <ul className="space-y-0.5" aria-busy={list.loading || undefined}>{children}</ul>
      {list.error ? <p className="break-all px-3 pt-2 text-caption-1-regular text-status-yellow-text">{t('git.sectionReadFailed', { error: list.error })}</p> : null}
      {list.hasMore ? <div className="flex justify-center pt-2">
        <Button size="small" variant="secondary" disabled={list.loadingMore} leadingIcon={list.loadingMore ? undefined : IconArrowDownSLine}
          onClick={() => void list.loadMore()}>
          {list.loadingMore ? <Spinner size="sm" className="text-current" /> : null}{t('git.loadMore')}
        </Button>
      </div> : null}
    </>;
  }
  return <>
    <div className="flex shrink-0 items-center gap-2 px-6 pb-2">
      {filter}
      <span className="min-w-0 flex-1 truncate text-end text-caption-1-regular text-text-tertiary" title={list.repository}>
        {repository ? <bdi>{repository}</bdi> : null}
      </span>
      <IconAction icon={list.loading ? SpinnerIcon : IconRefreshLine} size="sm" aria-label={t('git.refreshList')} tooltip
        disabled={list.loading || list.unsupported} onClick={list.refresh} />
    </div>
    <ScrollArea className="min-h-0 flex-1" contentClassName="px-3 pt-1 pb-4" surface="full">{body}</ScrollArea>
  </>;
}

function StateFilter({ value, onChange }: { value: GitHubListState; onChange: (state: GitHubListState) => void }) {
  const t = useT();
  return <SegmentedControl aria-label={t('git.listFilter')} selectedKeys={[value]}
    onSelectionChange={keys => { const next = [...keys][0]; if (next) onChange(next as GitHubListState); }}>
    <SegmentedControlItem id="open">{t('git.filterOpen')}</SegmentedControlItem>
    <SegmentedControlItem id="closed">{t('git.filterClosed')}</SegmentedControlItem>
    <SegmentedControlItem id="all">{t('git.filterAll')}</SegmentedControlItem>
  </SegmentedControl>;
}

export function GitPullRequestsPanel({ list, state, onStateChange, currentNumber }: {
  list: GitHubList<'pull-requests'>; state: GitHubListState; onStateChange: (state: GitHubListState) => void;
  /** The current branch's PR, pinned first. */
  currentNumber?: number;
}) {
  const items = currentNumber === undefined ? list.items
    : [...list.items.filter(pr => pr.number === currentNumber), ...list.items.filter(pr => pr.number !== currentNumber)];
  return <ListShell kind="pull-requests" list={list} filter={<StateFilter value={state} onChange={onStateChange} />}>
    {items.map(pr => <PullRequestRow key={pr.number} pr={pr} current={pr.number === currentNumber} />)}
  </ListShell>;
}

export function GitIssuesPanel({ list, state, onStateChange, onAgent, agentDisabled }: {
  list: GitHubList<'issues'>; state: GitHubListState; onStateChange: (state: GitHubListState) => void;
  onAgent?: (issue: GitHubIssueItem) => void; agentDisabled: boolean;
}) {
  return <ListShell kind="issues" list={list} filter={<StateFilter value={state} onChange={onStateChange} />}>
    {list.items.map(issue => <IssueRow key={issue.number} issue={issue} agentDisabled={agentDisabled}
      onAgent={onAgent ? () => onAgent(issue) : undefined} />)}
  </ListShell>;
}

export function GitRunsPanel({ list, scope, onScopeChange, branch, onAgent, agentDisabled }: {
  list: GitHubList<'runs'>; scope: 'branch' | 'all'; onScopeChange: (scope: 'branch' | 'all') => void;
  /** The current branch; without one only "all branches" is offered. */
  branch: string;
  onAgent?: (run: GitHubRunItem) => void; agentDisabled: boolean;
}) {
  const t = useT();
  const filter = <SegmentedControl aria-label={t('git.listFilter')} selectedKeys={[branch ? scope : 'all']}
    onSelectionChange={keys => { const next = [...keys][0]; if (next) onScopeChange(next === 'branch' ? 'branch' : 'all'); }}>
    <SegmentedControlItem id="branch" isDisabled={!branch}>{t('git.ciThisBranch')}</SegmentedControlItem>
    <SegmentedControlItem id="all">{t('git.ciAllBranches')}</SegmentedControlItem>
  </SegmentedControl>;
  return <ListShell kind="runs" list={list} filter={filter}
    emptyTitle={branch && scope === 'branch' ? t('git.emptyRunsBranch', { branch }) : undefined}>
    {list.items.map(run => <RunRow key={run.id} run={run} agentDisabled={agentDisabled}
      onAgent={onAgent ? () => onAgent(run) : undefined} />)}
  </ListShell>;
}
