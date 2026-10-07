import { useState } from 'react';
import type { User } from '../../types/api';
import { UserMenu } from './UserMenu';

/** "Oliver Brown" → "OB"; one word → its first letter; nothing usable → "?". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? '') : '';
  return (first + last).toUpperCase() || '?';
}

/** The user's picture, or their initials on green where there is none. */
export function Avatar({ user }: { user: User }) {
  // The picture is on Google's servers and may be missing, blocked, or gone.
  const [failed, setFailed] = useState(false);

  if (user.avatarUrl && !failed) {
    return (
      <img
        src={user.avatarUrl}
        alt=""
        // Google's avatar host refuses requests that say which site they come from.
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-9 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-avatar text-xs font-semibold text-white"
    >
      {initialsOf(user.name)}
    </span>
  );
}

/**
 * Who is signed in: picture, name, and email, with the account menu on the
 * right. A name or an address too long for the card is cut with an ellipsis
 * and given in full in a tooltip.
 */
export function UserCard({ user }: { user: User }) {
  return (
    <div className="flex h-14 items-center gap-1 rounded-2xl bg-surface pr-1 pl-3">
      <Avatar user={user} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-ink" title={user.name}>
          {user.name}
        </p>
        <p className="truncate text-2xs text-muted" title={user.email}>
          {user.email}
        </p>
      </div>
      <UserMenu user={user} />
    </div>
  );
}
