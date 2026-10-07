import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import type { PaginationMeta } from '../../types/api';

const number = (value: number): string => value.toLocaleString('en-US');

/** A step to another page: a real link, or, at either end, the same arrow going nowhere. */
function Step({
  to,
  label,
  children,
}: {
  to: string | null;
  label: string;
  children: React.ReactNode;
}) {
  const shape = 'flex size-8 items-center justify-center rounded-full';

  if (to === null) {
    return (
      <span role="link" aria-disabled aria-label={label} className={`${shape} text-line`}>
        {children}
      </span>
    );
  }
  return (
    <Link
      to={to}
      aria-label={label}
      className={`${shape} text-icon transition-colors hover:bg-surface hover:text-ink-soft`}
    >
      {children}
    </Link>
  );
}

/**
 * "26–50 of 785", and arrows to the pages on either side. The Figma draws a
 * list short enough not to need this. The arrows are links that change
 * `?page=` and nothing else in the address, so a page can be bookmarked,
 * reloaded, and gone back to.
 */
export function Pagination({ meta, shown }: { meta: PaginationMeta; shown: number }) {
  const location = useLocation();
  const first = (meta.page - 1) * meta.pageSize + 1;
  const last = first + shown - 1;

  const pageLink = (page: number): string => {
    const search = new URLSearchParams(location.search);
    if (page === 1) search.delete('page');
    else search.set('page', String(page));
    const query = search.toString();
    return `${location.pathname}${query ? `?${query}` : ''}`;
  };

  return (
    <nav aria-label="Pages" className="flex items-center justify-end gap-1 py-3 pr-4">
      <p className="mr-2 text-xs text-muted">
        {number(first)}–{number(last)} of {number(meta.total)}
      </p>
      <Step to={meta.page > 1 ? pageLink(meta.page - 1) : null} label="Previous page">
        <ChevronLeft className="size-4" aria-hidden />
      </Step>
      <Step to={meta.page < meta.totalPages ? pageLink(meta.page + 1) : null} label="Next page">
        <ChevronRight className="size-4" aria-hidden />
      </Step>
    </nav>
  );
}
