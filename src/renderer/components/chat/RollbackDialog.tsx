import { useEffect, useRef, useState } from 'react';
import type { CheckpointFileChange, CheckpointPreview, CheckpointSkippedFile, RollbackMode } from '@todex/protocol/v2';
import { useT, type MessageKey } from '../../i18n';
import { ConfirmDialog } from '../ui/modal';
import { Spinner } from '../ui/spinner';

/** Paths listed per section; the rest is counted. */
const LISTED = 8;

const CHANGE_LABELS = {
  restore: 'chat.rollbackChange.restore',
  modify: 'chat.rollbackChange.modify',
  delete: 'chat.rollbackChange.delete',
} as const satisfies Record<CheckpointFileChange['change'], MessageKey>;

const SKIP_LABELS: Record<string, MessageKey> = {
  tooLarge: 'chat.rollbackSkip.tooLarge',
  nestedRepository: 'chat.rollbackSkip.nestedRepository',
};

/** Confirms rolling the workspace back to a reply's checkpoint: loads what
 * would change when it opens, and shows the files a rollback leaves alone. */
export function RollbackDialog({
  isOpen,
  onOpenChange,
  mode,
  latest,
  load,
  onConfirm,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  mode: RollbackMode;
  /** The conversation's latest reply: nothing of the conversation is undone. */
  latest: boolean;
  load: () => Promise<CheckpointPreview>;
  /** Resolves once the rollback finished (or failed and was reported). */
  onConfirm: () => Promise<unknown>;
}) {
  const t = useT();
  const [preview, setPreview] = useState<CheckpointPreview | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    setPreview(null);
    setError('');
    loadRef.current()
      .then((next) => { if (current) setPreview(next); })
      .catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { current = false; };
  }, [isOpen]);

  const description = mode === 'fork'
    ? t('chat.rollbackForkBody')
    : latest ? t('chat.rollbackLatestBody') : t('chat.rollbackFilesOnlyBody');
  const blocked = preview?.blocked;

  return (
    <ConfirmDialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title={t('chat.rollbackTitle')}
      description={description}
      confirmLabel={t('chat.rollbackConfirm')}
      cancelLabel={t('common.cancel')}
      tone="danger"
      isPending={pending}
      isConfirmDisabled={!preview || Boolean(blocked)}
      onConfirm={() => {
        setPending(true);
        void onConfirm().finally(() => {
          setPending(false);
          onOpenChange(false);
        });
      }}
    >
      <div className="flex flex-col gap-3">
        {error ? (
          <p role="alert" className="text-body-2-regular text-text-error-primary">{t('chat.rollbackPreviewFailed', { message: error })}</p>
        ) : !preview ? (
          <div className="flex items-center gap-2 text-body-2-regular text-text-secondary">
            <Spinner size="sm" />
            {t('chat.rollbackLoading')}
          </div>
        ) : (
          <>
            {blocked ? (
              <p role="alert" className="text-body-2-regular text-text-error-primary">
                {t(blocked === 'running' ? 'chat.rollbackBlockedRunning' : 'chat.rollbackBlockedWorkspace')}
              </p>
            ) : null}
            {preview.totalChanges === 0 ? (
              <p className="text-body-2-regular text-text-secondary">{t('chat.rollbackNoChanges')}</p>
            ) : (
              <PathList
                heading={t('chat.rollbackChanges', { count: preview.totalChanges })}
                total={preview.totalChanges}
                rows={preview.changes.map((change) => ({ path: change.path, label: t(CHANGE_LABELS[change.change] ?? 'chat.rollbackChange.modify') }))}
              />
            )}
            {preview.skippedCount > 0 ? (
              <PathList
                heading={t('chat.rollbackSkipped', { count: preview.skippedCount })}
                total={preview.skippedCount}
                rows={preview.skipped.map((file: CheckpointSkippedFile) => ({ path: file.path, label: SKIP_LABELS[file.reason] ? t(SKIP_LABELS[file.reason]) : file.reason }))}
              />
            ) : null}
          </>
        )}
      </div>
    </ConfirmDialog>
  );
}

function PathList({ heading, total, rows }: { heading: string; total: number; rows: { path: string; label: string }[] }) {
  const t = useT();
  const shown = rows.slice(0, LISTED);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-body-2-medium text-text-primary">{heading}</p>
      <ul className="flex flex-col gap-1 rounded-xl border border-separator-border px-3 py-2">
        {shown.map((row) => (
          <li key={row.path} className="flex items-center justify-between gap-3 text-caption-1-regular">
            <span dir="ltr" title={row.path} className="min-w-0 truncate font-mono text-text-secondary">{row.path}</span>
            <span className="shrink-0 text-text-tertiary">{row.label}</span>
          </li>
        ))}
        {total > shown.length ? (
          <li className="text-caption-1-regular text-text-tertiary">{t('chat.rollbackMore', { count: total - shown.length })}</li>
        ) : null}
      </ul>
    </div>
  );
}
