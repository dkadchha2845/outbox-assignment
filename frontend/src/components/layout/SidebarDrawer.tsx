import * as RadixDialog from '@radix-ui/react-dialog';
import { Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { User } from '../../types/api';
import { Sidebar } from './Sidebar';
import { useSlackOutcomeContext } from './slack-outcome-context';

/**
 * The sidebar, on a window too narrow to keep it beside the list: a button in
 * the top bar, and the same sidebar in a panel that slides over the page.
 * The Figma draws 1440 px only; this follows from its structure and adds
 * nothing to it.
 *
 * It is a Radix dialog, so the focus moves into it and back, Escape closes
 * it, and the page behind it is hidden from assistive technology meanwhile.
 */
export function SidebarDrawer({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const slack = useSlackOutcomeContext();

  // A failed attempt to connect Slack is explained in the sidebar. It is
  // opened, so that the explanation is not left where nobody is looking.
  useEffect(() => {
    if (slack.error) setOpen(true);
  }, [slack.error]);

  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Trigger
        aria-label="Open navigation"
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-icon transition-colors hover:bg-surface hover:text-ink-soft"
      >
        <Menu className="size-[1.125rem]" aria-hidden />
      </RadixDialog.Trigger>

      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/25" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 overflow-y-auto bg-canvas shadow-popover outline-none"
        >
          <RadixDialog.Title className="sr-only">Navigation</RadixDialog.Title>
          {/* Following one of its links is the end of its job. */}
          <div
            onClick={(event) => {
              if ((event.target as HTMLElement).closest('a')) setOpen(false);
            }}
          >
            <Sidebar user={user} />
          </div>
          <RadixDialog.Close
            aria-label="Close navigation"
            className="absolute top-5 right-2 flex size-8 items-center justify-center rounded-full text-icon transition-colors hover:bg-surface hover:text-ink-soft"
          >
            <X className="size-[1.125rem]" aria-hidden />
          </RadixDialog.Close>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
