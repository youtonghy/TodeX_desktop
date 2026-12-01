import { getLocale, translate } from '../i18n';

/** "5 分钟前" / "2 hours ago"; a minute or less reads as just now. */
export function relativeTime(at: number): string {
  const seconds = Math.round((at - Date.now()) / 1000);
  if (seconds > -60) return translate(getLocale(), 'notify.justNow');
  const format = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  const minutes = Math.round(seconds / 60);
  if (minutes > -60) return format.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours > -24) return format.format(hours, 'hour');
  return format.format(Math.round(hours / 24), 'day');
}
