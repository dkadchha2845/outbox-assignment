import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronDown, Clock } from 'lucide-react';
import { useForm, useWatch, type Resolver } from 'react-hook-form';
import type { Sender } from '../../types/api';
import { PAGE_COLUMN, PageHeader } from '../layout/PageHeader';
import { initialSender } from '../../hooks/useSenders';
import { composeSchema, emptyCompose, hasWork, type ComposeValues } from './compose-schema';
import { FieldError, FieldRow } from './Field';
import { LeaveGuard } from './LeaveGuard';
import { NumberField } from './NumberField';

const NOT_YET = 'This part of the form is added in a later step';

/**
 * The Compose form, laid out on the Figma's frame: From, To, Subject, the two
 * number boxes, and the editor area, under a header with the back arrow at
 * the left and Send at the right. The whole page is one `<form>`, so Send in
 * the header submits it.
 */
export function ComposeForm({ senders, back }: { senders: Sender[]; back: string }) {
  // The two numbers are bounded by the sender that is chosen at the moment of checking.
  const resolver: Resolver<ComposeValues> = (values, context, options) =>
    zodResolver(composeSchema(senders.find((sender) => sender.id === values.senderId)))(
      values,
      context,
      options,
    );

  const form = useForm<ComposeValues>({
    defaultValues: emptyCompose(initialSender(senders)),
    resolver,
    // A field is checked when it is left, and from then on as it is typed in.
    mode: 'onTouched',
  });
  const { errors } = form.formState;
  const values = useWatch({ control: form.control });
  const sender = senders.find((candidate) => candidate.id === values.senderId);

  return (
    <form noValidate onSubmit={(event) => event.preventDefault()} className="min-h-dvh pb-10">
      <LeaveGuard active={hasWork(values)} />

      <PageHeader back={back} title="Compose New Email">
        <button
          type="button"
          disabled
          aria-label="Send later"
          title={NOT_YET}
          className="flex size-8 items-center justify-center rounded-full text-icon disabled:cursor-not-allowed"
        >
          <Clock className="size-5" aria-hidden />
        </button>
        <button
          type="submit"
          disabled
          title={NOT_YET}
          className="ml-2 inline-flex h-(--size-control) min-w-[6.3125rem] items-center justify-center rounded-full border border-primary px-6 text-sm text-primary disabled:cursor-not-allowed disabled:opacity-60"
        >
          Send
        </button>
      </PageHeader>

      <main className={`mt-5 ${PAGE_COLUMN}`}>
        <div className="flex h-[2.375rem] items-center">
          <span id="from-label" className="w-[3.375rem] shrink-0 text-sm text-ink">
            From
          </span>
          <button
            type="button"
            disabled
            aria-labelledby="from-label"
            title={NOT_YET}
            className="flex h-[2.375rem] min-w-[13.8125rem] items-center justify-between gap-2 rounded-sm bg-surface-neutral px-2.5 text-base text-black disabled:cursor-not-allowed"
          >
            {sender?.email ?? 'No sender'}
            <ChevronDown className="size-4 text-icon" aria-hidden />
          </button>
        </div>

        <div className="mt-[0.5625rem]">
          <FieldRow label="To" htmlFor="to" errorId="to-error">
            <input
              id="to"
              type="text"
              disabled
              title={NOT_YET}
              placeholder="recipient@example.com"
              className="h-[3.4375rem] w-full bg-transparent px-2.5 text-base text-ink outline-none disabled:cursor-not-allowed"
            />
          </FieldRow>

          <FieldRow
            label="Subject"
            htmlFor="subject"
            errorId="subject-error"
            error={errors.subject?.message}
          >
            <input
              id="subject"
              type="text"
              placeholder="Subject"
              autoComplete="off"
              aria-invalid={errors.subject !== undefined}
              aria-describedby="subject-error"
              className="h-[3.4375rem] w-full bg-transparent px-2.5 text-base text-ink outline-none"
              {...form.register('subject')}
            />
          </FieldRow>
        </div>

        <div className="mt-2.5 flex flex-wrap items-start gap-x-[1.8125rem] gap-y-2">
          <div>
            <NumberField
              id="delay"
              label="Delay between 2 emails"
              step="any"
              min={0}
              invalid={errors.delaySeconds !== undefined}
              registration={form.register('delaySeconds', { valueAsNumber: true })}
            />
            <FieldError id="delay-error">{errors.delaySeconds?.message}</FieldError>
          </div>
          <div>
            <NumberField
              id="hourly-limit"
              label="Hourly Limit"
              labelGap="mr-1.5"
              step={1}
              min={1}
              invalid={errors.hourlyLimit !== undefined}
              registration={form.register('hourlyLimit', { valueAsNumber: true })}
            />
            <FieldError id="hourly-limit-error">{errors.hourlyLimit?.message}</FieldError>
          </div>
        </div>

        <div
          aria-disabled
          title={NOT_YET}
          className="mt-4 min-h-[29.625rem] rounded-lg bg-surface-sunken p-4 text-body text-placeholder"
        >
          Type Your Reply...
        </div>
      </main>
    </form>
  );
}
