import { Skeleton } from '../ui/Skeleton';
import { EmailTable } from './EmailList';
import type { EmailView } from './EmailRow';

/** Widths of the subject-and-preview bar, so that the rows do not look ruled. */
const TEXT_WIDTHS = ['w-3/5', 'w-4/5', 'w-1/2', 'w-2/3', 'w-3/4', 'w-2/5', 'w-3/5', 'w-1/2'];

/**
 * The list before its first rows arrive: the same table, with rows of the
 * same height and the same divider, holding grey shapes where the recipient,
 * the pill, and the text will be. When the emails arrive they take the place
 * of these rows and nothing on the page moves.
 */
export function EmailListSkeleton({ view, caption }: { view: EmailView; caption: string }) {
  return (
    <div role="status">
      <span className="sr-only">Loading {caption.toLowerCase()}…</span>
      {/* The shapes are for the eye. Read out, they would be a table of nothing. */}
      <div aria-hidden>
        <EmailTable view={view} caption={caption} busy>
          {TEXT_WIDTHS.map((width, index) => (
            <tr key={index} className="h-(--size-row) border-b border-line-soft">
              <td className="max-w-(--size-row-lead) min-w-(--size-row-lead) pr-3 pl-6">
                <Skeleton className="h-3 w-32" />
              </td>
              <td className="w-px pr-1.5">
                {/* The time pill is wider than the "Sent" pill. */}
                <Skeleton
                  className={view === 'scheduled' ? 'h-(--size-pill) w-30' : 'h-(--size-pill) w-11'}
                />
              </td>
              <td className="w-full max-w-0">
                <Skeleton className={`h-3 ${width}`} />
              </td>
              <td className="w-px pr-6 pl-4">
                <Skeleton className="h-3 w-14" />
              </td>
            </tr>
          ))}
        </EmailTable>
      </div>
    </div>
  );
}
