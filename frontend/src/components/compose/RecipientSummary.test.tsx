import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ParsedRecipients } from '../../services/recipients';
import { fakeApiWithSession, ok, renderApp } from '../../test/app';
import { aSender } from '../../test/fixtures';

const leads = (count: number) =>
  Array.from({ length: count }, (_, index) => `lead${index + 1}@example.com`);

/** The API's own example: 270 rows, of which 250 valid, 8 invalid, 12 duplicates. */
const RESULT: ParsedRecipients = {
  counts: { rows: 270, valid: 250, invalid: 8, duplicates: 12 },
  valid: leads(250),
  invalid: [
    { row: 14, value: 'bob@', reason: 'INVALID_SYNTAX' },
    { row: 99, value: `${'a'.repeat(70)}@example.com`, reason: 'TOO_LONG' },
  ],
  duplicates: [{ row: 31, value: 'lead1@example.com' }],
  detectedColumn: 'email',
  truncated: { invalid: false, duplicates: false },
};

/** Compose, with a file just uploaded that the server answered `result` for. */
async function uploaded(result: ParsedRecipients = RESULT, typedFirst = '') {
  const server = fakeApiWithSession();
  server.on('GET /api/senders', () => ok([aSender()]));
  server.on('POST /api/emails/recipients/parse', () => ok(result));
  renderApp('/compose');
  const to = await screen.findByRole('textbox', { name: 'To' });
  if (typedFirst) await userEvent.type(to, typedFirst);
  await userEvent.upload(
    screen.getByLabelText('Recipient list file'),
    new File(['email\nada@example.com'], 'leads.csv', { type: 'text/csv' }),
  );
  const summary = await screen.findByRole('region', { name: 'Uploaded list' });
  return { summary, to };
}
/** The three counts, as "250 valid". */
const counts = (summary: HTMLElement) =>
  within(summary)
    .getAllByRole('term')
    .map((term) => `${term.previousElementSibling?.textContent} ${term.textContent}`);
const showRows = (summary: HTMLElement) =>
  userEvent.click(within(summary).getByRole('button', { name: /the rows that were left out/ }));

describe('the summary of an uploaded list', () => {
  it('names the file, the rows read, and the column the addresses came from', async () => {
    const { summary } = await uploaded();

    expect(within(summary).getByRole('status')).toHaveTextContent(
      'leads.csv · 270 rows · addresses from the “email” column',
    );
  });

  it('shows the server’s counts of valid, invalid, and duplicate rows', async () => {
    const { summary } = await uploaded();

    expect(counts(summary)).toEqual(['250 valid', '8 invalid', '12 duplicates']);
  });

  it('shows the counts the server gives, not the length of the lists it sent', async () => {
    // The server caps the lists at 100 entries and says so; its counts stay exact.
    const { summary } = await uploaded({
      ...RESULT,
      counts: { rows: 5400, valid: 250, invalid: 340, duplicates: 4810 },
      truncated: { invalid: true, duplicates: true },
    });

    expect(counts(summary)).toEqual(['250 valid', '340 invalid', '4,810 duplicates']);
  });

  it('writes one row and one duplicate in the singular', async () => {
    const { summary } = await uploaded({
      ...RESULT,
      counts: { rows: 1, valid: 0, invalid: 0, duplicates: 1 },
      valid: [],
      invalid: [],
    });

    expect(within(summary).getByRole('status')).toHaveTextContent('leads.csv · 1 row ·');
    expect(counts(summary)).toEqual(['0 valid', '0 invalid', '1 duplicate']);
  });

  it('leaves out the column when the server found none to name', async () => {
    const { summary } = await uploaded({ ...RESULT, detectedColumn: null });

    expect(within(summary).getByRole('status')).toHaveTextContent(/^leads\.csv · 270 rows$/);
  });
});

describe('the rows an upload left out', () => {
  it('are hidden until asked for', async () => {
    const { summary } = await uploaded();
    const toggle = within(summary).getByRole('button', {
      name: 'Show the rows that were left out',
    });

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(summary).queryByRole('table')).not.toBeInTheDocument();
  });

  it('list each invalid row with its line in the file, its value, and the reason', async () => {
    const { summary } = await uploaded();

    await showRows(summary);
    const invalid = within(summary).getByRole('table', { name: 'Invalid' });

    expect(
      within(invalid)
        .getAllByRole('row')
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole('cell')
            .map((cell) => cell.textContent),
        ),
    ).toEqual([
      ['Row 14', 'bob@', 'Not an email address'],
      ['Row 99', `${'a'.repeat(70)}@example.com`, 'Too long to be an email address'],
    ]);
    expect(
      within(summary).getByRole('button', { name: 'Hide the rows that were left out' }),
    ).toHaveAttribute('aria-expanded', 'true');
  });

  it('list the duplicates too', async () => {
    const { summary } = await uploaded();

    await showRows(summary);
    const duplicates = within(summary).getByRole('table', { name: 'Duplicates' });

    expect(within(duplicates).getByText('Row 31')).toBeInTheDocument();
    expect(within(duplicates).getByText('lead1@example.com')).toBeInTheDocument();
    expect(within(duplicates).getByText('Repeats an earlier row')).toBeInTheDocument();
  });

  it('say so when the server sent only the first hundred', async () => {
    const { summary } = await uploaded({
      ...RESULT,
      counts: { rows: 5400, valid: 250, invalid: 340, duplicates: 12 },
      truncated: { invalid: true, duplicates: false },
    });

    await showRows(summary);

    expect(
      within(summary).getByRole('table', { name: 'Invalid (the first 2 of 340)' }),
    ).toBeInTheDocument();
    expect(within(summary).getByRole('table', { name: 'Duplicates' })).toBeInTheDocument();
  });

  it('can be hidden again', async () => {
    const { summary } = await uploaded();
    await showRows(summary);

    await userEvent.click(
      within(summary).getByRole('button', { name: 'Hide the rows that were left out' }),
    );

    expect(within(summary).queryByRole('table')).not.toBeInTheDocument();
  });

  it('are not offered when nothing was left out', async () => {
    const { summary } = await uploaded({
      ...RESULT,
      counts: { rows: 250, valid: 250, invalid: 0, duplicates: 0 },
      invalid: [],
      duplicates: [],
    });

    expect(counts(summary)).toEqual(['250 valid', '0 invalid', '0 duplicates']);
    expect(within(summary).queryByRole('button', { name: /left out/ })).not.toBeInTheDocument();
  });

  it('show an empty value as "(empty)", not as nothing', async () => {
    const { summary } = await uploaded({
      ...RESULT,
      invalid: [{ row: 7, value: '', reason: 'INVALID_SYNTAX' }],
    });

    await showRows(summary);

    expect(within(summary).getByText('(empty)')).toBeInTheDocument();
  });
});

describe('the valid count after the upload', () => {
  it('goes down when the user removes one of the file’s addresses', async () => {
    const { summary } = await uploaded();

    await userEvent.click(screen.getByRole('button', { name: 'Remove lead2@example.com' }));

    expect(counts(summary)[0]).toBe('249 valid');
    expect(summary).toHaveTextContent('1 removed by you');
    // The other two are the server's, and stay.
    expect(counts(summary).slice(1)).toEqual(['8 invalid', '12 duplicates']);
  });

  it('is not changed by an address the user typed', async () => {
    const { summary, to } = await uploaded();

    await userEvent.type(to, 'typed@example.com ');

    expect(counts(summary)[0]).toBe('250 valid');
    expect(summary).not.toHaveTextContent('removed');
  });

  it('says how many of the file’s addresses were in the list already', async () => {
    const { summary } = await uploaded(RESULT, 'lead5@example.com lead9@example.com ');

    expect(counts(summary)[0]).toBe('250 valid');
    expect(summary).toHaveTextContent('2 already in the list');
    expect(summary).not.toHaveTextContent('removed');
  });

  it('counts a removal correctly when some of the file’s addresses were there already', async () => {
    const { summary } = await uploaded(RESULT, 'lead5@example.com lead9@example.com ');

    // lead5 was typed before the upload and is also in the file.
    await userEvent.click(screen.getByRole('button', { name: 'Remove lead5@example.com' }));

    expect(counts(summary)[0]).toBe('249 valid');
    expect(summary).toHaveTextContent('2 already in the list · 1 removed by you');
  });
});

describe('the upload summary itself', () => {
  it('can be dismissed, and leaves the recipients where they are', async () => {
    const { summary } = await uploaded();

    await userEvent.click(
      within(summary).getByRole('button', { name: 'Dismiss the upload summary' }),
    );

    expect(screen.queryByRole('region', { name: 'Uploaded list' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show all 250 recipients' })).toBeInTheDocument();
  });

  it('is replaced by the next upload’s, and removed when the next file is refused', async () => {
    await uploaded();

    await userEvent.upload(screen.getByLabelText('Recipient list file'), new File([], 'empty.csv'));

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Uploaded list' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('“empty.csv” is empty.');
  });
});
