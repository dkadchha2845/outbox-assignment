import type { LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router';
import { cn } from '../../lib/cn';

/**
 * One entry of the sidebar: an icon, a name, and a count. It is a real link,
 * so which entry is active is decided by the address and nothing else, and
 * opening one in a new tab works.
 */
export function NavItem({
  to,
  icon: Icon,
  label,
  count,
}: {
  to: string;
  icon: LucideIcon;
  label: string;
  /** Undefined while it is not known. Nothing is shown then, not a zero. */
  count: number | undefined;
}) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex h-(--size-control) items-center gap-3 rounded-xl pr-5 pl-4 text-sm transition-colors',
          isActive ? 'bg-primary-tint font-semibold text-ink' : 'text-ink-soft hover:bg-surface',
        )
      }
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count === undefined ? null : (
        <span className="text-xs font-normal text-muted">{count.toLocaleString('en-US')}</span>
      )}
    </NavLink>
  );
}
