import { useEffect } from 'react';
import { useBlocker } from 'react-router';
import { Dialog, dialogButton } from '../ui/Dialog';

/**
 * Asks before unsent work is thrown away. While `active`, any move to another
 * page of the application (the back arrow, a link, the browser's Back) is
 * held until the user answers, and closing or reloading the tab gets the
 * browser's own question.
 */
export function LeaveGuard({ active }: { active: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      active && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    if (!active) return;
    // The browser shows its own wording; all a page can do is ask for the question.
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [active]);

  return (
    <Dialog
      alert
      open={blocker.state === 'blocked'}
      onOpenChange={(open) => {
        if (!open) blocker.reset?.();
      }}
      title="Discard this email?"
      description="It has not been scheduled. If you leave now, what you have written will be lost."
      footer={
        <>
          <button type="button" className={dialogButton.quiet} onClick={() => blocker.reset?.()}>
            Keep writing
          </button>
          <button type="button" className={dialogButton.danger} onClick={() => blocker.proceed?.()}>
            Discard
          </button>
        </>
      }
    />
  );
}
