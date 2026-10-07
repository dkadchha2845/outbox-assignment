import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, LogOut } from 'lucide-react';
import { useSignOut } from '../../hooks/useAuth';
import type { User } from '../../types/api';

/**
 * The menu behind the chevron on the user card. The Figma draws the chevron
 * and nothing behind it; signing out is what belongs there.
 *
 * Radix supplies the behavior a menu needs and is easy to get wrong: focus
 * moves into it and back, arrow keys move through it, Escape closes it, and
 * it is announced as a menu.
 */
export function UserMenu({ user }: { user: User }) {
  const signOut = useSignOut();

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label="Account menu"
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-icon transition-colors hover:bg-line hover:text-ink-soft data-[state=open]:bg-line"
      >
        <ChevronDown className="size-4" aria-hidden />
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className="z-50 min-w-56 rounded-xl bg-canvas p-1.5 shadow-popover"
        >
          <DropdownMenu.Label className="px-2.5 pt-1.5 pb-2 text-xs text-muted">
            Signed in as
            <span className="block truncate text-sm text-ink" title={user.email}>
              {user.email}
            </span>
          </DropdownMenu.Label>
          <DropdownMenu.Separator className="mx-1 mb-1 h-px bg-line-soft" />
          <DropdownMenu.Item
            // Kept open while the request runs, so that its failure can be shown here.
            onSelect={(event) => {
              event.preventDefault();
              signOut.mutate();
            }}
            disabled={signOut.isPending}
            className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-sm text-ink outline-none select-none data-[disabled]:text-placeholder data-[highlighted]:bg-surface"
          >
            <LogOut className="size-4 text-icon" aria-hidden />
            {signOut.isPending ? 'Signing out…' : 'Sign out'}
          </DropdownMenu.Item>
          {signOut.isError ? (
            <p role="alert" className="px-2.5 pt-1 pb-1.5 text-xs text-danger">
              Could not sign out. You are still signed in. Please try again.
            </p>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
