/**
 * Every route of the application, in one place. Components link with these,
 * never with a string of their own, so that a path is changed here and
 * nowhere else. See docs/ARCHITECTURE.md, section 8.
 */
export const paths = {
  login: '/login',
  scheduled: '/scheduled',
  sent: '/sent',
  compose: '/compose',
  email: (id: string) => `/emails/${encodeURIComponent(id)}`,
  /** Where a signed-in user lands. */
  home: '/scheduled',
} as const;
