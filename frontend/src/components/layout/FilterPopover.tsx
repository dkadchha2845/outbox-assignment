import * as Popover from '@radix-ui/react-popover';
import { ListFilter, X, ChevronDown } from 'lucide-react';
import { useListFilters } from '../../hooks/useSearchParamsState';
import { useSenders } from '../../hooks/useSenders';
import { cn } from '../../lib/cn';
import { useState, useEffect } from 'react';

export function FilterPopover() {
  const { filters, set } = useListFilters();
  const { data: senders = [] } = useSenders();
  const [open, setOpen] = useState(false);

  // Local state for the form so we don't update the URL on every keystroke
  const [senderId, setSenderId] = useState(filters.senderId ?? '');
  const [from, setFrom] = useState(filters.from ?? '');
  const [to, setTo] = useState(filters.to ?? '');

  // Reset local state when popover opens or URL changes
  useEffect(() => {
    if (open) {
      setSenderId(filters.senderId ?? '');
      setFrom(filters.from ?? '');
      setTo(filters.to ?? '');
    }
  }, [open, filters]);

  const hasActiveFilters = Boolean(filters.senderId || filters.from || filters.to);

  const applyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    set({ senderId, from, to });
    setOpen(false);
  };

  const clearFilters = () => {
    set({ senderId: '', from: '', to: '' });
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Filter"
          className={cn(
            'flex size-8 items-center justify-center rounded-full transition-colors',
            hasActiveFilters
              ? 'bg-primary-tint text-primary'
              : 'text-icon hover:bg-surface hover:text-ink-soft',
          )}
        >
          <ListFilter className="size-[1.125rem]" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-50 w-[340px] rounded-xl border border-line bg-canvas p-5 shadow-xl outline-none"
        >
          <div className="mb-5 flex items-center justify-between">
            <h3 className="font-semibold text-ink">Filters</h3>
            <Popover.Close asChild>
              <button
                type="button"
                className="rounded-full p-1.5 text-icon outline-none transition-colors hover:bg-surface hover:text-ink-soft focus-visible:bg-surface focus-visible:text-ink-soft focus-visible:ring-2 focus-visible:ring-primary"
                aria-label="Close"
              >
                <X className="size-4" aria-hidden />
              </button>
            </Popover.Close>
          </div>

          <form onSubmit={applyFilters} className="flex flex-col gap-5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="filter-sender" className="text-xs font-medium text-ink-soft">
                Sender
              </label>
              <div className="relative">
                <select
                  id="filter-sender"
                  value={senderId}
                  onChange={(e) => setSenderId(e.target.value)}
                  className="h-(--size-control) w-full appearance-none rounded-md border border-line bg-transparent pl-3 pr-8 text-sm text-ink outline-none transition-colors focus-visible:border-primary"
                >
                  <option value="">Any sender</option>
                  {senders.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.email}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-icon"
                  aria-hidden
                />
              </div>
            </div>

            <div className="flex gap-4">
              <div className="flex flex-1 flex-col gap-1.5 min-w-0">
                <label htmlFor="filter-from" className="text-xs font-medium text-ink-soft">
                  From
                </label>
                <input
                  type="date"
                  id="filter-from"
                  value={from}
                  max={to || undefined}
                  onChange={(e) => setFrom(e.target.value)}
                  className="h-(--size-control) w-full rounded-md border border-line bg-transparent px-3 text-sm text-ink outline-none transition-colors focus-visible:border-primary"
                />
              </div>
              <div className="flex flex-1 flex-col gap-1.5 min-w-0">
                <label htmlFor="filter-to" className="text-xs font-medium text-ink-soft">
                  To
                </label>
                <input
                  type="date"
                  id="filter-to"
                  value={to}
                  min={from || undefined}
                  onChange={(e) => setTo(e.target.value)}
                  className="h-(--size-control) w-full rounded-md border border-line bg-transparent px-3 text-sm text-ink outline-none transition-colors focus-visible:border-primary"
                />
              </div>
            </div>

            <div className="mt-2 flex gap-3">
              <button
                type="button"
                onClick={clearFilters}
                className="h-(--size-control) flex-1 rounded-full border border-line text-sm text-ink transition-colors hover:bg-surface"
              >
                Clear
              </button>
              <button
                type="submit"
                className="h-(--size-control) flex-1 rounded-full bg-primary text-sm text-canvas transition-colors hover:bg-primary-strong"
              >
                Apply
              </button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
