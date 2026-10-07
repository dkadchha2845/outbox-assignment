import { Link, useLocation } from 'react-router';
import { cn } from '../../lib/cn';
import type { SentStatus } from '../../services/emails';

const number = (value: number): string => value.toLocaleString('en-US');

/**
 * All, Sent, or Failed, above the Sent list. The choices are links that set
 * `?status=` in the address, so a filtered list can be reloaded and shared,
 * and they drop `?page=`: page 3 of everything is not page 3 of the failures.
 *
 * The Figma has no failed email and so no filter. The Sent view shows this
 * only once something has failed (or a filter is on).
 */
export function StatusFilter({
  active,
  counts,
}: {
  active: SentStatus | undefined;
  /** Undefined while the counts are not known; the choices are then shown without numbers. */
  counts: { sent: number; failed: number } | undefined;
}) {
  const { pathname } = useLocation();
  const choices: { status: SentStatus | undefined; label: string; count: number | undefined }[] = [
    { status: undefined, label: 'All', count: counts ? counts.sent + counts.failed : undefined },
    { status: 'sent', label: 'Sent', count: counts?.sent },
    { status: 'failed', label: 'Failed', count: counts?.failed },
  ];

  return (
    <nav aria-label="Filter by status" className="flex items-center gap-1.5 pb-2 pl-4">
      {choices.map(({ status, label, count }) => (
        <Link
          key={label}
          to={status ? `${pathname}?status=${status}` : pathname}
          aria-current={status === active ? 'true' : undefined}
          className={cn(
            'flex h-7 items-center gap-1.5 rounded-full px-3 text-xs transition-colors',
            status === active
              ? 'bg-primary-tint font-semibold text-ink'
              : 'text-ink-soft hover:bg-surface',
          )}
        >
          {label}
          {count === undefined ? null : (
            <span className="font-normal text-muted">{number(count)}</span>
          )}
        </Link>
      ))}
    </nav>
  );
}
