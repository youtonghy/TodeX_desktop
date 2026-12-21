import type { TodeXSession } from '../../session/useTodeXSession';
import { useT } from '../../i18n';
import { useEffect, useState } from 'react';
import { useNoticeToast } from '../useNoticeToast';
import { Input } from '@/components/base/input/input';
import { ExpandableAction } from '../ExpandableAction';
import { IconRefreshLine } from '@/components/foundations/icons/icons';
import { cx } from '@/utils/cx';
import { ScrollArea } from '@/components/ui/scroll-area';
import { GitDiffText } from '../GitDiffText';

export function GitDiffPane({ session }: { session: TodeXSession }) {
  const t = useT();
  const conversation = session.activeConversation;
  const state = conversation ? session.gitDiffByConversation[conversation.id] : undefined;
  const workspacePath = session.activeWorkspace?.path || '';
  const selectedRepoPath = (session.activeWorkspace && session.selectedGitRepoByWorkspace[session.activeWorkspace.id]) || workspacePath;
  const [pathDraft, setPathDraft] = useState(selectedRepoPath);
  useNoticeToast(state?.error !== session.lastError ? state?.error : null, { variant: 'danger', scope: conversation?.id });

  useEffect(() => {
    setPathDraft(selectedRepoPath);
  }, [selectedRepoPath]);

  // Opening the tab (or switching to a conversation without a diff yet)
  // reads it right away instead of showing an empty pane.
  const conversationId = conversation?.id;
  const hasState = Boolean(state);
  useEffect(() => {
    if (conversationId && !hasState) void session.requestGitDiff(conversationId, selectedRepoPath);
    // Only a conversation change triggers the read; refresh is manual.
  }, [conversationId]);

  const handleRefresh = () => {
    if (conversation) {
      void session.requestGitDiff(conversation.id, pathDraft);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col px-4 pb-4 pt-3">
      <div className="mb-3 flex items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleRefresh();
          }}
          className="min-w-0 flex-1"
        >
          <Input
            aria-label={t('workbench.gitPath')}
            size="small"
            value={pathDraft}
            onChange={setPathDraft}
            placeholder="/path/to/workspace..."
            inputClassName="text-caption-1-regular"
          />
        </form>
        <div className="flex shrink-0 items-center gap-2">
          <ExpandableAction
            icon={IconRefreshLine}
            iconClassName={cx(state?.status === 'loading' && 'animate-spin motion-reduce:animate-none')}
            label={t('workbench.refresh')}
            disabled={!conversation || state?.status === 'loading'}
            onClick={handleRefresh}
            aria-label={t('workbench.refreshGitDiff')}
          />
        </div>
      </div>
      <ScrollArea
        surface="secondary"
        className="min-h-0 flex-1 overflow-hidden rounded-2xl bg-background-secondary-default"
        contentClassName="p-3"
      >
        <GitDiffText state={state} />
      </ScrollArea>
    </div>
  );
}
