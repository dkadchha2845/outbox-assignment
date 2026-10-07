import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Plus } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useCreateSender } from '../../hooks/useSenders';
import { messageOf } from '../ui/ErrorState';
import type { Sender } from '../../types/api';

/**
 * The Figma's "From" select: the address the email is sent from, on a grey
 * rounded box with a chevron. It opens a menu of the user's senders that can
 * send, and under them "Add sender" (PRD, section 8), which has the server
 * make a new Ethereal mailbox and chooses it.
 */
export function SenderSelect({
  id,
  labelledBy,
  senders,
  value,
  onChange,
  invalid = false,
  describedBy,
}: {
  id: string;
  /** The ID of the "From" label. */
  labelledBy: string;
  senders: Sender[];
  /** The chosen sender's ID, or `''`. */
  value: string;
  /** Given the sender itself: one that was just added is not in `senders` yet. */
  onChange: (sender: Sender) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  const auth = useAuth();
  const create = useCreateSender();
  // A sender that was switched off cannot send, and is not offered.
  const usable = senders.filter((sender) => sender.isActive);
  const chosen = usable.find((sender) => sender.id === value);

  const addSender = () => {
    // While one is being made the menu item is disabled, so this cannot be reached twice.
    if (auth.status !== 'authenticated') return;
    create.mutate(
      { displayName: auth.user.name },
      {
        onSuccess: (sender) => {
          onChange(sender);
          setOpen(false);
        },
      },
    );
  };

  return (
    <DropdownMenu.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) create.reset();
      }}
    >
      <DropdownMenu.Trigger
        id={id}
        // "From", then the address: both are read out.
        aria-labelledby={`${labelledBy} ${id}`}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className="flex h-[2.375rem] max-w-full min-w-[13.8125rem] items-center justify-between gap-2 rounded-sm bg-surface-neutral px-2.5 text-base text-black aria-[invalid=true]:outline aria-[invalid=true]:outline-danger"
      >
        <span className="truncate">{chosen?.email ?? 'Choose a sender'}</span>
        <ChevronDown className="size-4 shrink-0 text-icon" aria-hidden />
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 max-w-[calc(100vw-2rem)] min-w-(--radix-dropdown-menu-trigger-width) rounded-xl bg-canvas p-1.5 shadow-popover"
        >
          <DropdownMenu.RadioGroup
            value={value}
            onValueChange={(id) => {
              const sender = usable.find((candidate) => candidate.id === id);
              if (sender) onChange(sender);
            }}
          >
            {usable.map((sender) => (
              <DropdownMenu.RadioItem
                key={sender.id}
                value={sender.id}
                className="flex min-h-11 cursor-default items-center gap-3 rounded-lg px-2.5 py-1.5 outline-none select-none data-[highlighted]:bg-surface"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{sender.email}</span>
                  <span className="block truncate text-xs text-muted">{sender.displayName}</span>
                </span>
                <DropdownMenu.ItemIndicator>
                  <Check className="size-4 text-primary" aria-hidden />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>

          {usable.length > 0 ? (
            <DropdownMenu.Separator className="mx-1 my-1 h-px bg-line-soft" />
          ) : null}

          <DropdownMenu.Item
            // Kept open while the mailbox is made, so that a failure can be shown here.
            onSelect={(event) => {
              event.preventDefault();
              addSender();
            }}
            disabled={create.isPending}
            className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-sm text-primary-strong outline-none select-none data-[disabled]:text-placeholder data-[highlighted]:bg-surface"
          >
            <Plus className="size-4" aria-hidden />
            {create.isPending ? 'Creating a mailbox…' : 'Add sender'}
          </DropdownMenu.Item>
          {create.isError ? (
            <p role="alert" className="max-w-72 px-2.5 pt-1 pb-1.5 text-xs text-danger">
              {messageOf(create.error)}
            </p>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
