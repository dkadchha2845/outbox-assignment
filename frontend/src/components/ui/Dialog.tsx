import * as RadixDialog from '@radix-ui/react-dialog';
import { useRef, type ReactNode } from 'react';

/**
 * A question the user has to answer before going on, over a dimmed page.
 * Radix keeps focus inside it, closes on Escape, and hides the page behind
 * it from assistive technology. The look is the Figma's "Send Later"
 * popover: white, radius 12, its shadow.
 *
 * Returning the focus is done here. Radix returns it to the dialog's
 * `Trigger`, and these dialogs have none: they are opened by state (a
 * request's result, a blocked navigation, a button elsewhere). Without this
 * the focus would be left on the page's body when one closes, and a keyboard
 * user would start again from the top.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  alert = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** The buttons, right-aligned. */
  footer: ReactNode;
  /** A warning that must be answered: announced as an alert, and not dismissed by a click outside. */
  alert?: boolean;
}) {
  /** What had the focus when the dialog opened. */
  const opener = useRef<Element | null>(null);

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/25" />
        <RadixDialog.Content
          role={alert ? 'alertdialog' : 'dialog'}
          onInteractOutside={(event) => {
            if (alert) event.preventDefault();
          }}
          // Called before Radix moves the focus in.
          onOpenAutoFocus={() => {
            opener.current = document.activeElement;
          }}
          onCloseAutoFocus={(event) => {
            const from = opener.current;
            opener.current = null;
            // If it is gone (the dialog's answer removed it), whoever removed it places the focus.
            if (from instanceof HTMLElement && from.isConnected) {
              event.preventDefault();
              from.focus();
            }
          }}
          // Without a description Radix warns; `undefined` says there is none on purpose.
          {...(description ? {} : { 'aria-describedby': undefined })}
          className="fixed top-1/2 left-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl bg-canvas p-5 shadow-popover outline-none"
        >
          <RadixDialog.Title className="text-base font-semibold text-ink">
            {title}
          </RadixDialog.Title>
          {description ? (
            <RadixDialog.Description className="mt-1.5 text-sm text-muted">
              {description}
            </RadixDialog.Description>
          ) : null}
          {children}
          <div className="mt-6 flex items-center justify-end gap-2">{footer}</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** The two buttons of the Figma's popover footer: "Cancel" as text, "Done" outlined in green. */
export const dialogButton = {
  quiet:
    'inline-flex h-[2.125rem] items-center rounded-full px-4 text-sm text-ink transition-colors hover:bg-surface disabled:opacity-60',
  primary:
    'inline-flex h-[2.125rem] min-w-[5.375rem] items-center justify-center rounded-full border border-primary px-5 text-sm text-primary transition-colors hover:bg-primary-tint disabled:cursor-progress disabled:opacity-60',
  danger:
    'inline-flex h-[2.125rem] min-w-[5.375rem] items-center justify-center rounded-full border border-danger px-5 text-sm text-danger transition-colors hover:bg-danger-tint',
} as const;
