import { ListFilter, RotateCw, Search } from 'lucide-react';
import { cn } from '../../lib/cn';

/**
 * The row above the list: the search field, and the filter and refresh icons
 * to its right, as in the Figma.
 *
 * Refresh works. Search and filter are drawn here and given their behavior in
 * Phase 17; until then they are disabled, and say so, so that nothing on the
 * screen looks usable and is not.
 */
export function TopBar({
  onRefresh,
  isRefreshing,
}: {
  onRefresh: () => void;
  isRefreshing: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <label className="flex h-(--size-search) w-full max-w-[42rem] min-w-0 items-center gap-2 rounded-full bg-surface px-4">
        <Search className="size-4 shrink-0 text-icon" aria-hidden />
        <span className="sr-only">Search emails</span>
        <input
          type="search"
          placeholder="Search"
          disabled
          title="Search arrives with the list views"
          className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-placeholder disabled:cursor-not-allowed"
        />
      </label>

      <button
        type="button"
        disabled
        aria-label="Filter"
        title="Filters arrive with the list views"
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
