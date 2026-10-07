import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronsUpDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** The pieces the editor's toolbar is made of: a button, a divider, and a small menu. */

const button =
  'flex h-7 shrink-0 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-surface disabled:text-line disabled:hover:bg-transparent';

export function Tool({
  label,
  icon: Icon,
  onClick,
  active,
  disabled = false,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  /** For a format that is on or off. Left out for an action such as Undo. */
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      // The click must not take the selection out of the text it is about to format.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(button, 'w-7', active && 'bg-surface text-ink')}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}

export const Divider = () => <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-line" />;

/** One of the two small menus of the toolbar: an icon with the Figma's up-and-down chevrons. */
export function ToolMenu({
  label,
  icon: Icon,
  children,
}: {
  label: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        title={label}
        className={cn(button, 'gap-0.5 px-1.5')}
      >
        <Icon className="size-4" aria-hidden />
        <ChevronsUpDown className="size-3 text-icon" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 min-w-44 rounded-xl bg-canvas p-1.5 shadow-popover"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export const menuItem =
  'flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-sm text-ink outline-none select-none data-[highlighted]:bg-surface data-[state=checked]:font-semibold';
