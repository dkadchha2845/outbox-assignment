import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ParsedRecipients } from '../../services/recipients';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { aSender } from '../../test/fixtures';

const PARSE = 'POST /api/emails/recipients/parse';

async function open() {
  const server = fakeApiWithSession();
  server.on('GET /api/senders', () => ok([aSender()]));
  const app = renderApp('/compose');
  const to = await screen.findByRole('textbox', { name: 'To' });
  return { server, to, ...app };
}
const chips = () =>
  within(screen.getByRole('list', { name: 'Recipients' }))
    .queryAllByRole('listitem')
    .map((chip) => chip.textContent);

/** What the server answers for a list with these valid addresses. */
const parsed = (valid: string[], rest: Partial<ParsedRecipients> = {}): ParsedRecipients => ({
  counts: { rows: valid.length, valid: valid.length, invalid: 0, duplicates: 0 },
  valid,
  invalid: [],
  duplicates: [],
  detectedColumn: 'email',
  truncated: { invalid: false, duplicates: false },
  ...rest,
});
const leads = (count: number) =>
  Array.from({ length: count }, (_, index) => `lead${index + 1}@example.com`);
const aFile = (name = 'leads.csv', content = 'email\nada@example.com\n') =>
  new File([content], name, { type: 'text/csv' });
const fileInput = () => screen.getByLabelText('Recipient list file');

describe('typing recipients', () => {
  it('shows the Figma’s placeholder while there are none', async () => {
    const { to } = await open();

    expect(to).toHaveAttribute('placeholder', 'recipient@example.com');
    expect(chips()).toEqual([]);
  });

  it.each([
    ['Enter', '{Enter}'],
    ['a comma', ','],
    ['a semicolon', ';'],
    ['a space', ' '],
  ])('adds the address as a chip on %s, and empties the field', async (_name, key) => {
    const { to } = await open();

    await userEvent.type(to, `Ada@Example.com${key}`);

    expect(chips()).toEqual(['ada@example.com']);
    expect(to).toHaveValue('');
    expect(to).toHaveAttribute('placeholder', '');
  });

  it('adds addresses from text that arrives without key presses, as from a phone’s keyboard', async () => {
    const { to } = await open();

    // The field's value changes, and no key event says a comma or a space was pressed.
    fireEvent.change(to, { target: { value: 'ada@example.com, grace@example.com alan@' } });

    expect(chips()).toEqual(['ada@example.com', 'grace@example.com']);
    expect(to).toHaveValue('alan@');
    expect(await screen.findByRole('alert')).toHaveTextContent('“alan@” is not an email address.');
  });

  it('adds what is in the field when the field is left', async () => {
    const { to } = await open();

    await userEvent.type(to, 'ada@example.com');
    await userEvent.tab();

    expect(chips()).toEqual(['ada@example.com']);
  });

  it('does not submit the form on Enter', async () => {
    const { to, server } = await open();

    await userEvent.type(to, 'ada@example.com{Enter}');

    expect(server.requests.filter((request) => request.startsWith('POST'))).toEqual([]);
    expect(screen.queryByText('Enter a subject')).not.toBeInTheDocument();
  });

  it('takes a pasted list apart, whatever separates the addresses', async () => {
    const { to } = await open();
    await userEvent.click(to);

    await userEvent.paste('ada@example.com, grace@example.com;\nalan@example.com');

    expect(chips()).toEqual(['ada@example.com', 'grace@example.com', 'alan@example.com']);
  });

  it('adds an address only once', async () => {
    const { to } = await open();

    await userEvent.type(to, 'ada@example.com ADA@example.com grace@example.com ');

    expect(chips()).toEqual(['ada@example.com', 'grace@example.com']);
  });

  it('keeps what is not an address in the field, and says so', async () => {
    const { to } = await open();

    await userEvent.type(to, 'bob@{Enter}');

    expect(chips()).toEqual([]);
    expect(to).toHaveValue('bob@');
    expect(await screen.findByRole('alert')).toHaveTextContent('“bob@” is not an email address.');
    expect(to).toHaveAttribute('aria-invalid', 'true');
    expect(to).toHaveAccessibleDescription('“bob@” is not an email address.');
  });

  it('adds the good ones of a pasted list and names the bad ones', async () => {
    const { to } = await open();
    await userEvent.click(to);

    await userEvent.paste('ada@example.com nope bob@ grace@example.com');

    expect(chips()).toEqual(['ada@example.com', 'grace@example.com']);
    expect(to).toHaveValue('nope bob@');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '2 of these are not email addresses: nope, bob@',
    );
  });

  it('takes the message away once the address is corrected', async () => {
    const { to } = await open();
    await userEvent.type(to, 'bob@{Enter}');
    await screen.findByRole('alert');

    await userEvent.type(to, 'example.com{Enter}');

    expect(chips()).toEqual(['bob@example.com']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(to).toHaveAttribute('aria-invalid', 'false');
  });

  it('removes a recipient with its button, and the last one with Backspace', async () => {
    const { to } = await open();
    await userEvent.type(to, 'ada@example.com grace@example.com alan@example.com ');

    await userEvent.click(screen.getByRole('button', { name: 'Remove grace@example.com' }));
    expect(chips()).toEqual(['ada@example.com', 'alan@example.com']);

    await userEvent.type(to, '{Backspace}');
    expect(chips()).toEqual(['ada@example.com']);
  });

  it('deletes a character, not a recipient, when Backspace is pressed in a field with text', async () => {
    const { to } = await open();
    await userEvent.type(to, 'ada@example.com gra');

    await userEvent.type(to, '{Backspace}');

    expect(chips()).toEqual(['ada@example.com']);
    expect(to).toHaveValue('gr');
  });

  it('takes the message away when what was wrong is deleted', async () => {
    const { to } = await open();
    await userEvent.type(to, 'bob@{Enter}');
    await screen.findByRole('alert');

    await userEvent.clear(to);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(to).toHaveAttribute('aria-invalid', 'false');
  });

  it('asks for a recipient when the field is left with none', async () => {
    const { to } = await open();

    await userEvent.click(to);
    await userEvent.tab();

    expect(await screen.findByText('Add at least one recipient')).toBeInTheDocument();
  });

  it('counts a recipient as work that leaving would lose', async () => {
    const { to } = await open();
    await userEvent.type(to, 'ada@example.com ');

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });
});

describe('many recipients', () => {
  it('shows three chips and collapses the rest into "+N", as the Figma does', async () => {
    const { to } = await open();
    await userEvent.click(to);

    await userEvent.paste(leads(7).join(' '));

    expect(chips()).toEqual(['lead1@example.com', 'lead2@example.com', 'lead3@example.com']);
    const more = screen.getByRole('button', { name: 'Show all 7 recipients' });
    expect(more).toHaveTextContent('+4');
    expect(more).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows them all when "+N" is pressed, and three again on "Show fewer"', async () => {
    const { to } = await open();
    await userEvent.click(to);
    await userEvent.paste(leads(7).join(' '));

    await userEvent.click(screen.getByRole('button', { name: 'Show all 7 recipients' }));
    expect(chips()).toHaveLength(7);

    await userEvent.click(screen.getByRole('button', { name: 'Show fewer recipients' }));
    expect(chips()).toHaveLength(3);
  });

  it('has no "+N" for three or fewer', async () => {
    const { to } = await open();
    await userEvent.click(to);

    await userEvent.paste(leads(3).join(' '));

    expect(screen.queryByRole('button', { name: /Show all/ })).not.toBeInTheDocument();
  });
});

describe('"Upload List"', () => {
  it('sends the chosen file to the server as a form field named "file"', async () => {
    const { server } = await open();
    let body: unknown;
    server.on(PARSE, (init) => {
      body = init.body;
      return ok(parsed(['ada@example.com']));
    });
    const file = aFile();

    await userEvent.upload(fileInput(), file);

    await waitFor(() => expect(chips()).toEqual(['ada@example.com']));
    expect(body).toBeInstanceOf(FormData);
    expect([...(body as FormData).keys()]).toEqual(['file']);
    expect((body as FormData).get('file')).toBe(file);
  });

  it('opens the file chooser from the button', async () => {
    await open();
    let opened = false;
    fileInput().addEventListener('click', () => (opened = true));

    await userEvent.click(screen.getByRole('button', { name: 'Upload List' }));

    expect(opened).toBe(true);
    expect(fileInput()).toHaveAttribute('accept', '.csv,.txt');
  });

  it('adds the server’s valid addresses as chips, with "+N", and says how many', async () => {
    const { server } = await open();
    server.on(PARSE, () => ok(parsed(leads(250))));

    await userEvent.upload(fileInput(), aFile());

    expect(
      await screen.findByRole('button', { name: 'Show all 250 recipients' }),
    ).toHaveTextContent('+247');
    expect(chips()).toEqual(['lead1@example.com', 'lead2@example.com', 'lead3@example.com']);
    expect(screen.getByRole('region', { name: 'Uploaded list' })).toHaveTextContent('leads.csv');
  });

  it('adds to what was typed, without repeating an address', async () => {
    const { server, to } = await open();
    await userEvent.type(to, 'lead2@example.com typed@example.com ');
    server.on(PARSE, () => ok(parsed(leads(3))));

    await userEvent.upload(fileInput(), aFile());

    await userEvent.click(await screen.findByRole('button', { name: 'Show all 4 recipients' }));
    expect(chips()).toEqual([
      'lead2@example.com',
      'typed@example.com',
      'lead1@example.com',
      'lead3@example.com',
    ]);
  });

  it('says it is uploading, and cannot be pressed again, until the server answers', async () => {
    const { server } = await open();
    server.on(PARSE, () => new Promise<Response>(() => {}));

    await userEvent.upload(fileInput(), aFile());

    const button = await screen.findByRole('button', { name: 'Uploading…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('accepts the same file again after it was corrected', async () => {
    const { server } = await open();
    server.on(PARSE, () => ok(parsed(['ada@example.com'])));
    const file = aFile();

    await userEvent.upload(fileInput(), file);
    await waitFor(() => expect(server.count(PARSE)).toBe(1));
    await userEvent.upload(fileInput(), file);

    await waitFor(() => expect(server.count(PARSE)).toBe(2));
  });

  it('accepts a .txt file, and an ending in capitals', async () => {
    const { server } = await open();
    server.on(PARSE, () => ok(parsed(['ada@example.com'])));

    await userEvent.upload(fileInput(), aFile('LEADS.CSV'));
    await waitFor(() => expect(server.count(PARSE)).toBe(1));
    await userEvent.upload(fileInput(), new File(['ada@example.com'], 'list.txt'));

    await waitFor(() => expect(server.count(PARSE)).toBe(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('a file that is not uploaded', () => {
  // A real file chooser lets the user pick any file ("All files"), whatever `accept` says.
  const anyFile = () => userEvent.setup({ applyAccept: false });

  it('is refused for its ending, without a request', async () => {
    const { server } = await open();

    await anyFile().upload(fileInput(), new File(['x'], 'leads.xlsx'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '“leads.xlsx” is not a .csv or .txt file.',
    );
    expect(server.count(PARSE)).toBe(0);
  });

  it('is refused for its size, with the size and the limit, without a request', async () => {
    const { server } = await open();
    const big = new File([new Uint8Array(1_048_577 + 600_000)], 'big.csv');

    await userEvent.upload(fileInput(), big);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '“big.csv” is 1.6 MB. The largest list that can be uploaded is 1.0 MB.',
    );
    expect(server.count(PARSE)).toBe(0);
  });

  it('is accepted at exactly the limit', async () => {
    const { server } = await open();
    server.on(PARSE, () => ok(parsed(['ada@example.com'])));

    await userEvent.upload(fileInput(), new File([new Uint8Array(1_048_576)], 'edge.csv'));

    await waitFor(() => expect(server.count(PARSE)).toBe(1));
  });

  it('is refused when it is empty, without a request', async () => {
    const { server } = await open();

    await userEvent.upload(fileInput(), new File([], 'empty.csv'));

    expect(await screen.findByRole('alert')).toHaveTextContent('“empty.csv” is empty.');
    expect(server.count(PARSE)).toBe(0);
  });

  it.each([
    [413, 'PAYLOAD_TOO_LARGE', 'The file is larger than this server accepts (512 KB).'],
    [415, 'UNSUPPORTED_FILE_TYPE', 'Only .csv and .txt files can be uploaded.'],
    [422, 'INVALID_FILE', 'No email addresses were found in this file.'],
    [
      422,
      'TOO_MANY_RECIPIENTS',
      'A campaign can have at most 10000 recipients; this file has 12040.',
    ],
    [400, 'BAD_REQUEST', 'Upload exactly one file.'],
  ])(
    'shows what the server said when it answers %i %s, and adds nothing',
    async (status, code, message) => {
      const { server } = await open();
      server.on(PARSE, () => jsonResponse(status, { success: false, error: { code, message } }));

      await userEvent.upload(fileInput(), aFile());

      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(chips()).toEqual([]);
      expect(screen.getByRole('button', { name: 'Upload List' })).toBeEnabled();
    },
  );

  it('clears the message when another file is chosen', async () => {
    const { server } = await open();
    await userEvent.upload(fileInput(), new File([], 'empty.csv'));
    await screen.findByRole('alert');
    server.on(PARSE, () => ok(parsed(['ada@example.com'])));

    await userEvent.upload(fileInput(), aFile());

    await waitFor(() => expect(chips()).toEqual(['ada@example.com']));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the file’s input out of the tab order: the button is the way in', async () => {
    await open();

    expect(fileInput()).toHaveAttribute('tabindex', '-1');
    fireEvent.focus(screen.getByRole('button', { name: 'Upload List' }));
    expect(screen.getByRole('button', { name: 'Upload List' })).toHaveAttribute('type', 'button');
  });
});
