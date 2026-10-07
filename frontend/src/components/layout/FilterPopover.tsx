import * as Popover from '@radix-ui/react-popover';
import { Funnel } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { useListFilters } from '../../hooks/useSearchParamsState';
import { useSenders } from '../../hooks/useSenders';
import { cn } from '../../lib/cn';
import { dialogButton } from '../ui/Dialog';

/** An underlined field, as the Figma draws "Pick date & time" in the Send Later popover. */
const field =
  'h-9 w-full border-b border-line bg-transparent text-sm text-ink outline-none focus-visible:border-primary';

/**
 * The filter icon of the Figma's top bar, and what is behind it. The Figma
 * draws the icon and nothing more; the popover is built as its one popover,
 * "Send Later", is: the same width, radius, shadow, title, and footer.
 *
 * A list can be narrowed by sender and by a range of days. The filters live
 * in the address, like the search (D-57), and are written there when "Done"
 * is pressed, not while a date is half typed. While any is set the icon is
 * green, as the clock in Compose is once a time is chosen.
 */
export function FilterPopover() {
  const { filters, set } = useListFilters();
  const senders = useSenders().data ?? [];
  const id = useId();
  const [open, setOpen] = useState(false);
  // What is in the form. It starts from the address each time the popover opens.
  const [senderId, setSenderId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const active = [filters.senderId, filters.from, filters.to].filter(Boolean).length;
  const backwards = from !== '' && to !== '' && from > to;

  const apply = (event: FormEvent) => {
    event.preventDefault();
    if (backwards) return;
    set({ senderId, from, to });
    setOpen(false);
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSenderId(filters.senderId ?? '');
          setFrom(filters.from ?? '');
          setTo(filters.to ?? '');
        }
        setOpen(next);
      }}
    >
      <Popover.Trigger
        aria-label={active > 0 ? `Filter: ${active} active` : 'Filter'}
        title="Filter"
        className={cn(
          'flex size-8 items-center justify-center rounded-full transition-colors hover:bg-surface',
          active > 0 ? 'text-primary' : 'text-icon hover:text-ink-soft',
        )}
      >
        <Funnel className="size-[1.125rem]" aria-hidden />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={12}
          aria-label="Filters"
          className="z-50 w-80 rounded-xl bg-canvas p-4 shadow-popover outline-none"
        >
          <h2 className="text-base text-ink">Filters</h2>

          {/* The browser's own message for a date out of range is replaced by one in the popover's words. */}
          <form onSubmit={apply} noValidate>
            <label htmlFor={`${id}-sender`} className="mt-3 block text-xs text-muted">
              Sender
            </label>
            <select
              id={`${id}-sender`}
              value={senderId}
              onChange={(event) => setSenderId(event.target.value)}
              className={field}
            >
              <option value="">Any sender</option>
              {senders.map((sender) => (
                <option key={sender.id} value={sender.id}>
                  {sender.email}
                </option>
              ))}
            </select>

            <div className="mt-4 flex gap-4">
              <div className="min-w-0 flex-1">
                <label htmlFor={`${id}-from`} className="block text-xs text-muted">
                  From day
                </label>
                <input
                  id={`${id}-from`}
                  type="date"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                  className={field}
                />
              </div>
              <div className="min-w-0 flex-1">
                <label htmlFor={`${id}-to`} className="block text-xs text-muted">
                  To day
                </label>
                <input
                  id={`${id}-to`}
                  type="date"
                  value={to}
                  aria-invalid={backwards}
                  aria-describedby={backwards ? `${id}-problem` : undefined}
                  onChange={(event) => setTo(event.target.value)}
                  className={field}
                />
              </div>
            </div>
            {backwards ? (
              <p id={`${id}-problem`} role="alert" className="mt-1.5 text-xs text-danger">
                The last day is before the first.
              </p>
            ) : null}

            <div className="mt-5 flex items-center justify-end gap-2">
              {active > 0 ? (
                <button
                  type="button"
                  className={cn(dialogButton.quiet, 'mr-auto -ml-2 text-primary-strong')}
                  onClick={() => {
                    set({ senderId: '', from: '', to: '' });
                    setOpen(false);
                  }}
                >
                  Clear filters
                </button>
              ) : null}
              <Popover.Close type="button" className={dialogButton.quiet}>
                Cancel
              </Popover.Close>
              <button type="submit" className={dialogButton.primary}>
                Done
              </button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
