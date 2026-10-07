import { cn } from '../../lib/cn';

/**
 * A grey shape standing where content will be. The caller gives it the size
 * of what it stands for, so that nothing moves when the content arrives. It
 * is decoration: what is loading is said once, in words, by whoever uses it.
 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'block animate-pulse rounded-full bg-surface motion-reduce:animate-none',
        className,
      )}
    />
  );
}
