import { useState } from 'react';
import { useController, type Control } from 'react-hook-form';
import type { ParsedRecipients } from '../../services/recipients';
import type { ComposeValues } from './compose-schema';
import { FieldRow } from './Field';
import { RecipientInput } from './RecipientInput';
import { UploadList } from './UploadList';

/** What the server said about the last file uploaded, and what it added to the list. */
export interface UploadReport {
  fileName: string;
  result: ParsedRecipients;
  /** Addresses from the file that were not in the list already. */
  added: number;
}

const count = (value: number, noun: string): string =>
  `${value.toLocaleString('en-US')} ${noun}${value === 1 ? '' : 'es'}`;

/**
 * The To row of the Figma: the label, the recipients as chips with a field
 * for typing more, and "Upload List" at the right. Recipients come from
 * either or both (FR-10); the list holds each address once.
 */
export function RecipientsField({ control }: { control: Control<ComposeValues> }) {
  const { field, fieldState } = useController({ control, name: 'recipients' });
  const [entryProblem, setEntryProblem] = useState<string | null>(null);
  const [uploadProblem, setUploadProblem] = useState<string | null>(null);
  const [report, setReport] = useState<UploadReport | null>(null);

  const addFromFile = (result: ParsedRecipients, fileName: string) => {
    const known = new Set(field.value);
    const fresh = result.valid.filter((address) => !known.has(address));
    field.onChange([...field.value, ...fresh]);
    setReport({ fileName, result, added: fresh.length });
  };

  // What was just typed or chosen is said first; the form's own rule ("add a recipient") last.
  const error = entryProblem ?? uploadProblem ?? fieldState.error?.message;

  return (
    <div>
      <FieldRow
        label="To"
        htmlFor="to"
        errorId="to-error"
        error={error}
        end={
          <UploadList
            onParsed={addFromFile}
            onProblem={(message) => {
              setUploadProblem(message);
              if (message) setReport(null);
            }}
          />
        }
      >
        <RecipientInput
          id="to"
          value={field.value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          onProblem={setEntryProblem}
          invalid={error !== undefined}
          describedBy="to-error"
        />
      </FieldRow>
      {report ? (
        <p role="status" className="mt-1 pl-[3.375rem] text-xs text-muted">
          Added {count(report.added, 'address')} from {report.fileName}.
        </p>
      ) : null}
    </div>
  );
}
