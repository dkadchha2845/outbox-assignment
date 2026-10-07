import { Clock } from 'lucide-react';
import { formatFullDateTime, formatRowTime } from '../../lib/date';

/**
 * The orange pill on a scheduled row: a clock and the time, as in the Figma.
 * It is a `<time>`, so the exact moment is in the markup, and the tooltip
 * gives the date in full, which the pill itself is too small for.
 */
export function TimePill({ at, title }: { at: string; title?: string | undefined }) {
  return (
    <time
      dateTime={at}
      title={title ?? formatFullDateTime(at)}
      className="inline-flex h-(--size-pill) items-center gap-1 rounded-full border border-time-line bg-time-tint px-2 align-middle text-xs font-medium whitespace-nowrap text-time"
    >
      <Clock className="size-3 shrink-0" aria-hidden />
      {formatRowTime(at)}
    </time>
  );
}
