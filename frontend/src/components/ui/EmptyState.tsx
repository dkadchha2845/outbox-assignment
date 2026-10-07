import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

/**
 * What a list shows when it has nothing to list: what would be here, and,
 * where there is one, the way to put something here. The Figma draws no
 * empty list; this is built from its tokens.
 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  /** One or two sentences. */
  children: ReactNode;
  /** Drawn as the Figma's outlined green button: a link to somewhere, or something to do here. */
  action?: { label: string; to: string } | { label: string; onClick: () => void } | undefined;
}) {
  const button =
    'mt-5 inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-sm text-primary transition-colors hover:bg-primary-tint';

  return (
    <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-surface text-icon">
        <Icon className="size-5" aria-hidden />
      </span>
      <h2 className="mt-4 text-base font-semibold text-ink">{title}</h2>
      <p className="mt-1 text-sm text-muted">{children}</p>
      {action === undefined ? null : 'to' in action ? (
        <Link to={action.to} className={button}>
          {action.label}
        </Link>
      ) : (
        <button type="button" onClick={action.onClick} className={button}>
          {action.label}
        </button>
      )}
    </div>
  );
}
