import { ListFilter, RotateCw } from 'lucide-react';
import { cn } from '../../lib/cn';
import { SearchField } from './SearchField';

/**
 * The row above the list: the search field, and the filter and refresh icons
 * to its right, as in the Figma.
 *
 * Search and refresh work. The filter icon is drawn disabled, and says so,
 * until Task 17.3 gives it its popover (D-54).
 */
export function TopBar({
  searchLabel,
  onRefresh,
  isRefreshing,
}: {
  /** What the search field searches, for a screen reader: "Search scheduled emails". */
  searchLabel: string;
  onRefresh: () => void;
  isRefreshing: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <SearchField label={searchLabel} />

      <button
        type="button"
        disabled
        aria-label="Filter"
        title="Filters are added in a later step"
        className="flex size-8 items-center justify-center rounded-full text-icon disabled:cursor-not-allowed"
      >
        <ListFilter className="size-[1.125rem]" aria-hidden />
      </button>

      <button
        type="button"
        onClick={onRefresh}
        aria-label="Refresh"
        aria-busy={isRefreshing}
        className="flex size-8 items-center justify-center rounded-full text-icon transition-colors hover:bg-surface hover:text-ink-soft"
      >
        <RotateCw className={cn('size-[1.125rem]', isRefreshing && 'animate-spin')} aria-hidden />
      </button>
    </div>
  );
}
