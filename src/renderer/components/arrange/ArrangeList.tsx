import { IconExternalLinkLine, IconTimerLine } from '@/components/foundations/icons/icons';
import { Badge } from '@/components/base/badges/badge';
import { Button } from '@/components/base/buttons/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { IconAction } from '@/components/ui/icon-action';
import { cx } from '@/utils/cx';
import { formatResetInstant } from '../../session/helpers';
import type { ArrangeEntry } from '../../session/arrange';
import { useT } from '../../i18n';
import { useNow } from '../useNow';
import { useScheduleTimeLeft } from '../useScheduleTimeLeft';

/** Every scheduled send in view, soonest first, with send now / cancel /
 * open. Interrupted ones (the backend restarted and lost what it held) can
 * only be cancelled or opened; legacy task schedules only cancelled. */
export function ArrangeList({ entries, workspaceName, agentName, onSelect, onSendNow, onCancel, onOpen }: {
  entries: readonly ArrangeEntry[];
  workspaceName: (workspaceId: string) => string;
  agentName: (provider: string | undefined) => string | undefined;
  onSelect?: (entry: ArrangeEntry) => void;
  onSendNow: (entry: ArrangeEntry) => void;
  onCancel: (entry: ArrangeEntry) => void;
  onOpen: (entry: ArrangeEntry) => void;
}) {
  const t = useT();
  const now = useNow(entries.length > 0);
  const timeLeft = useScheduleTimeLeft();
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-2">
        <CardTitle>{t('arrange.list')}</CardTitle>
        <Badge color="neutral">{entries.length}</Badge>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <EmptyState size="sm" icon={IconTimerLine} title={t('arrange.listEmpty')} description={t('arrange.listEmptyHint')} />
        ) : (
          <ul className="flex flex-col divide-y divide-separator-border">
            {entries.map((entry) => {
              const at = Date.parse(entry.at ?? '');
              const agent = agentName(entry.provider);
              const meta = [
                workspaceName(entry.workspaceId),
                agent,
                entry.kind === 'legacy' ? t('arrange.legacy') : entry.task ? null : t('arrange.noTask'),
              ].filter(Boolean).join(' · ');
              return (
                <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
                  {onSelect ? (
                    <button
                      type="button"
                      onClick={() => onSelect(entry)}
                      className="-mx-2 flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                    >
                      <span className="truncate text-body-medium text-text-primary" title={entry.title}>{entry.title}</span>
                      <span className="truncate text-caption-1-regular text-text-tertiary">{meta}</span>
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-body-medium text-text-primary" title={entry.title}>{entry.title}</span>
                      <span className="truncate text-caption-1-regular text-text-tertiary">{meta}</span>
                    </div>
                  )}
                  <div className={cx('flex shrink-0 flex-col items-end gap-0.5 text-end', entry.interrupted ? 'text-text-error-primary' : 'text-text-secondary')}>
                    <span className="text-body-2-medium">{Number.isFinite(at) ? formatResetInstant(at) : ''}</span>
                    <span className="text-caption-1-regular">
                      {entry.interrupted ? t('schedule.tooltipInterrupted') : Number.isFinite(at) ? timeLeft(at - now) : ''}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {entry.kind === 'conversation' && !entry.interrupted ? (
                      <Button size="xs" variant="secondary" onClick={() => onSendNow(entry)}>{t('schedule.sendNow')}</Button>
                    ) : null}
                    <Button size="xs" variant="ghost" onClick={() => onCancel(entry)}>{t('schedule.cancel')}</Button>
                    {entry.conversation ? (
                      <IconAction size="sm" icon={IconExternalLinkLine} aria-label={t('arrange.open')} tooltip onClick={() => onOpen(entry)} />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
