import { useMutation } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useRef } from 'react';
import { parseRecipientFile, type ParsedRecipients } from '../../services/recipients';
import { messageOf } from '../ui/ErrorState';

/** The server's default limit (`MAX_UPLOAD_BYTES`). A server set lower says so itself, with a 413. */
export const MAX_UPLOAD_BYTES = 1_048_576;
const EXTENSIONS = ['.csv', '.txt'];

const megabytes = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`;

/**
 * What can be told about a file without reading it, so that an obviously
 * wrong one is not uploaded: its name's ending, and its size. Everything else
 * (the encoding, the column, every address) is the server's to judge.
 */
export function fileProblem(file: File): string | null {
  const name = file.name.toLowerCase();
  if (!EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return `“${file.name}” is not a .csv or .txt file.`;
  }
  if (file.size === 0) return `“${file.name}” is empty.`;
  if (file.size > MAX_UPLOAD_BYTES) {
    return `“${file.name}” is ${megabytes(file.size)}. The largest list that can be uploaded is ${megabytes(MAX_UPLOAD_BYTES)}.`;
  }
  return null;
}

/**
 * The Figma's "Upload List": green, with an upload icon, at the right of the
 * To row. It opens the file chooser, and sends the chosen file to the server
 * to be parsed.
 */
export function UploadList({
  onParsed,
  onProblem,
}: {
  onParsed: (result: ParsedRecipients, fileName: string) => void;
  /** Why the file was not taken, or null when a new attempt starts. */
  onProblem: (message: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: parseRecipientFile,
    onSuccess: (result, file) => onParsed(result, file.name),
    onError: (error) => onProblem(messageOf(error)),
  });

  const choose = (file: File | undefined) => {
    if (!file) return;
    const problem = fileProblem(file);
    onProblem(problem);
    if (!problem) upload.mutate(file);
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={EXTENSIONS.join(',')}
        aria-label="Recipient list file"
        // Reached through the button. On its own it would be a second, unlabelled-looking control.
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          choose(event.target.files?.[0]);
          // So that choosing the same file again, after correcting it, is a change.
          event.target.value = '';
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={upload.isPending}
        aria-busy={upload.isPending}
        className="ml-3 flex h-9 shrink-0 items-center gap-2 rounded-full px-3 text-base text-primary transition-colors hover:bg-primary-tint disabled:cursor-progress disabled:opacity-60"
      >
        <Upload className="size-4" aria-hidden />
        {upload.isPending ? 'Uploading…' : 'Upload List'}
      </button>
    </>
  );
}
