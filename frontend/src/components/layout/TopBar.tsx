import { RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { SearchField } from './SearchField';
import { FilterPopover } from './FilterPopover';

/**
 * The row above the list: the search field, and the filter and refresh icons
 * to its right, as in the Figma.
 */
export function TopBar({
  leading,
  searchLabel,
  onRefresh,
  isRefreshing,
}: {
  /** Before the search field: on a narrow window, the button that opens the sidebar. */
  leading?: ReactNode;
  /** What the search field searches, for a screen reader: "Search scheduled emails". */
  searchLabel: string;
  onRefresh: () => void;
  isRefreshing: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      {leading}
      <SearchField label={searchLabel} />

      <FilterPopover />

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
