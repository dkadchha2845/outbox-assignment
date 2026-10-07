import { useState } from 'react';
import { useController, type Control } from 'react-hook-form';
import type { ParsedRecipients } from '../../services/recipients';
import type { ComposeValues } from './compose-schema';
import { FieldRow } from './Field';
import { RecipientInput } from './RecipientInput';
import { RecipientSummary, type UploadReport } from './RecipientSummary';
import { UploadList } from './UploadList';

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
        <RecipientSummary
          report={report}
          recipients={field.value}
          onDismiss={() => setReport(null)}
        />
      ) : null}
    </div>
  );
}
