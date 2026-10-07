import { ChevronDown, Clock, Search, Send } from 'lucide-react';

/**
 * Pieces of the Figma rebuilt from tokens alone, with the Figma's own text, so
 * that the two can be laid side by side and measured against each other. Each
 * carries a `data-specimen` name for that purpose. These are not the
 * application's components; those come in the phases that build each screen.
 */
export function Specimens() {
  return (
    <div className="flex flex-wrap items-start gap-10">
      <aside className="w-(--size-sidebar) p-2" data-specimen="sidebar">
        <div
          className="flex h-14 items-center gap-2 rounded-2xl bg-surface px-3"
          data-specimen="user-card"
        >
          <span className="size-9 shrink-0 rounded-full bg-avatar" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-ink" data-specimen="user-name">
              Oliver Brown
            </span>
            <span className="block text-2xs text-muted" data-specimen="user-email">
              oliver.brown@domain.io
            </span>
          </span>
          <ChevronDown className="size-4 text-icon" aria-hidden />
        </div>

        <button
          type="button"
          className="mt-2.5 h-(--size-control) w-full rounded-full border border-primary text-sm text-primary"
          data-specimen="compose-button"
        >
          Compose
        </button>

        <p
          className="mt-7 px-4 text-label font-medium tracking-wide text-faint uppercase"
          data-specimen="section-label"
        >
          Core
        </p>
        <div
          className="mt-1.5 flex h-(--size-control) items-center gap-3 rounded-xl bg-primary-tint px-4 text-sm font-semibold text-ink"
          data-specimen="nav-active"
        >
          <Clock className="size-4" aria-hidden />
          <span className="flex-1">Scheduled</span>
          <span className="text-xs font-normal text-muted">12</span>
        </div>
        <div
          className="flex h-(--size-control) items-center gap-3 rounded-xl px-4 text-sm text-ink-soft"
          data-specimen="nav-inactive"
        >
          <Send className="size-4" aria-hidden />
          <span className="flex-1">Sent</span>
          <span className="text-xs text-muted">785</span>
        </div>
      </aside>

      <div className="w-[36rem] space-y-0">
        <div
          className="flex h-(--size-search) items-center gap-2.5 rounded-full bg-surface px-4 text-sm text-placeholder"
          data-specimen="search"
        >
          <Search className="size-4 text-icon" aria-hidden />
          Search
        </div>

        <div
          className="mt-4 flex h-(--size-row) items-center border-b border-line-soft px-6 text-sm"
          data-specimen="row"
        >
          <span className="w-52 shrink-0 text-ink">To: John Smith</span>
          <span
            className="mr-1.5 inline-flex h-(--size-pill) shrink-0 items-center gap-1 rounded-full border border-time-line bg-time-tint px-2.5 text-xs font-medium text-time"
            data-specimen="time-pill"
          >
            <Clock className="size-3" aria-hidden />
            Tue 9:15:12 AM
          </span>
          <span className="shrink-0 font-medium text-ink">Meeting follow-up</span>
          <span className="ml-1.5 truncate text-placeholder">
            - Hi John, just wanted to follow up on our meeting...
          </span>
        </div>
        <div
          className="flex h-(--size-row) items-center border-b border-line-soft px-6 text-sm"
          data-specimen="row-sent"
        >
          <span className="w-52 shrink-0 text-ink">To: Sarah Wilson</span>
          <span
            className="mr-1.5 inline-flex h-(--size-pill) shrink-0 items-center rounded-full border border-sent-line bg-sent-tint px-3.5 text-xs font-medium text-ink-soft"
            data-specimen="sent-pill"
          >
            Sent
          </span>
          <span className="shrink-0 font-medium text-ink">Re: Project Update</span>
          <span className="ml-1.5 truncate text-placeholder">- Thanks for the update...</span>
        </div>

        <div className="mt-6 flex items-center gap-1.5">
          {['tame@jmail.com', 'lame@jmail.com'].map((address) => (
            <span
              key={address}
              className="inline-flex h-7 items-center rounded-full border border-primary bg-primary-tint px-2.5 text-sm text-black"
              data-specimen="chip"
            >
              {address}
            </span>
          ))}
        </div>
      </div>

      <div
        className="w-(--size-login-card) rounded-xl border border-line px-14 py-10"
        data-specimen="login-card"
      >
        <h2 className="text-center text-display font-bold tracking-snug text-ink">Login</h2>
        <button
          type="button"
          className="mt-6 h-(--size-button) w-full rounded-lg bg-primary-tint text-base tracking-tight text-ink"
          data-specimen="google-button"
        >
          Login with Google
        </button>
        <p className="mt-5 text-center text-sm tracking-wide text-faint">
          or sign up through email
        </p>
        <div
          className="mt-5 flex h-(--size-input) items-center rounded-lg bg-surface px-5 text-sm text-muted"
          data-specimen="login-input"
        >
          Email ID
        </div>
        <button
          type="button"
          className="mt-7 h-(--size-button) w-full rounded-lg bg-primary text-base text-white"
          data-specimen="login-button"
        >
          Login
        </button>
      </div>

      <div className="w-80 rounded-xl bg-canvas p-4 shadow-popover" data-specimen="popover">
        <p className="text-base text-ink">Send Later</p>
        <p className="mt-6 border-b border-line pb-2.5 text-sm text-placeholder">
          Pick date & time
        </p>
        <p className="mt-6 text-sm text-ink-soft">Tomorrow, 10:00 AM</p>
        <div className="mt-8 flex items-center justify-end gap-8 text-sm">
          <span className="text-ink">Cancel</span>
          <span className="inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-primary">
            Done
          </span>
        </div>
      </div>
    </div>
  );
}
