import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

/**
 * The top of a full page (the detail view, Compose), as the Figma draws it: a
 * back arrow, the title beside it, and whatever belongs to the page at the
 * right. The arrow is a link, so where it goes is an address, and a page that
 * must ask before it is left (Compose) can do so in one place.
 */
export function PageHeader({
  back,
  title,
  children,
}: {
  /** Where the arrow goes. */
  back: string;
  title: string;
  /** The right-hand side. */
  children?: ReactNode;
}) {
  return (
    <header className="flex min-h-[4.375rem] items-center gap-1.5 pr-4 pl-3">
      <Link
        to={back}
        aria-label="Back"
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink transition-colors hover:bg-surface"
      >
        <ArrowLeft className="size-6" aria-hidden />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-title text-ink" title={title}>
        {title}
      </h1>
      {children}
    </header>
  );
}

/** The column a full page's content is set in: from x = 200 on the Figma's frame, 1040 wide. */
export const PAGE_COLUMN = 'max-w-[77.5rem] px-6 xl:pr-0 xl:pl-[12.5rem]';
