import { describe, expect, it } from 'vitest';
import { aSender } from '../../test/fixtures';
import {
  composeSchema,
  emptyCompose,
  hasWork,
  visibleTextOf,
  type ComposeValues,
} from './compose-schema';

const now = () => new Date('2026-10-07T12:00:00.000Z');
const sender = aSender({ limits: { hourlyLimit: 150, minDelayMs: 2500 } });

const valid: ComposeValues = {
  senderId: sender.id,
  recipients: ['ada@example.com'],
  subject: 'Meeting follow-up',
  bodyHtml: '<p>Hi Ada</p>',
  delaySeconds: 3,
  hourlyLimit: 100,
  startAt: null,
};

/** The message for each field that fails, or `{}` if the values pass. */
function problems(values: Partial<ComposeValues>, limits: typeof sender | 'none' = sender) {
  const schema = composeSchema(limits === 'none' ? undefined : limits, now);
  const result = schema.safeParse({ ...valid, ...values });
  if (result.success) return {};
  return Object.fromEntries(
    result.error.issues.map((issue) => [issue.path.join('.'), issue.message]),
  );
}

describe('the Compose form’s rules', () => {
  it('accept a complete email', () => {
    expect(problems({})).toEqual({});
  });

  it('need a sender and at least one recipient', () => {
    expect(problems({ senderId: '' })).toEqual({ senderId: 'Choose who this is from' });
    expect(problems({ recipients: [] })).toEqual({ recipients: 'Add at least one recipient' });
  });

  describe('for the subject', () => {
    it('need one, and do not count spaces as one', () => {
      expect(problems({ subject: '' })).toEqual({ subject: 'Enter a subject' });
      expect(problems({ subject: '   ' })).toEqual({ subject: 'Enter a subject' });
    });

    it('allow 200 characters and refuse 201', () => {
      expect(problems({ subject: 'a'.repeat(200) })).toEqual({});
      expect(problems({ subject: 'a'.repeat(201) })).toEqual({
        subject: 'Keep the subject to 200 characters or fewer',
      });
    });

    it('measure the length without the spaces around it, as the server does', () => {
      expect(problems({ subject: `  ${'a'.repeat(200)}  ` })).toEqual({});
    });

    it('refuse a line break, which would start another mail header', () => {
      expect(problems({ subject: 'Hello\r\nBcc: someone@example.com' })).toEqual({
        subject: 'The subject must be a single line',
      });
    });
  });

  describe('for the message', () => {
    it.each(['', '<p></p>', '<p>   </p>', '<p><br></p>', '<p>&nbsp;</p>', '<ul><li></li></ul>'])(
      'refuse %j, which has nothing in it to read',
      (bodyHtml) => {
        expect(problems({ bodyHtml })).toEqual({ bodyHtml: 'Write a message' });
      },
    );

    it('refuse one longer than the server takes', () => {
      expect(problems({ bodyHtml: `<p>${'a'.repeat(100_000)}</p>` })).toEqual({
        bodyHtml: 'This message is too long to send (100 KB at most)',
      });
    });
  });

  describe('for the delay', () => {
    it('refuse one shorter than the sender’s minimum, and name the minimum', () => {
      expect(problems({ delaySeconds: 2.4 })).toEqual({
        delaySeconds: 'At least 2.5 seconds for this sender',
      });
      expect(problems({ delaySeconds: 2.5 })).toEqual({});
    });

    it('write "1 second", not "1 seconds"', () => {
      const oneSecond = aSender({ limits: { hourlyLimit: 200, minDelayMs: 1000 } });

      expect(problems({ delaySeconds: 0.5 }, oneSecond)).toEqual({
        delaySeconds: 'At least 1 second for this sender',
      });
    });

    it('refuse more than an hour', () => {
      expect(problems({ delaySeconds: 3600 })).toEqual({});
      expect(problems({ delaySeconds: 3601 })).toEqual({
        delaySeconds: 'At most 3600 seconds (one hour)',
      });
    });

    it('ask for a number when the box is empty', () => {
      expect(problems({ delaySeconds: Number.NaN })).toEqual({
        delaySeconds: 'Enter the delay in seconds',
      });
    });
  });

  describe('for the hourly limit', () => {
    it('refuse more than the sender’s limit, and name it', () => {
      expect(problems({ hourlyLimit: 150 })).toEqual({});
      expect(problems({ hourlyLimit: 151 })).toEqual({
        hourlyLimit: 'At most 150 an hour for this sender',
      });
    });

    it('refuse zero, a negative number, and a fraction', () => {
      expect(problems({ hourlyLimit: 0 })).toEqual({ hourlyLimit: 'At least 1 an hour' });
      expect(problems({ hourlyLimit: -5 })).toEqual({ hourlyLimit: 'At least 1 an hour' });
      expect(problems({ hourlyLimit: 10.5 })).toEqual({ hourlyLimit: 'A whole number of emails' });
    });

    it('ask for a number when the box is empty', () => {
      expect(problems({ hourlyLimit: Number.NaN })).toEqual({
        hourlyLimit: 'Enter how many emails an hour',
      });
    });
  });

  describe('for the start time', () => {
    it('accept "now", a time ahead, and one within the last minute', () => {
      expect(problems({ startAt: null })).toEqual({});
      expect(problems({ startAt: new Date('2026-10-08T09:00:00.000Z') })).toEqual({});
      expect(problems({ startAt: new Date('2026-10-07T11:59:30.000Z') })).toEqual({});
    });

    it('refuse a time that has passed', () => {
      expect(problems({ startAt: new Date('2026-10-07T11:58:00.000Z') })).toEqual({
        startAt: 'Choose a time in the future',
      });
    });

    it('refuse a time more than a year away', () => {
      expect(problems({ startAt: new Date('2027-10-08T12:00:00.000Z') })).toEqual({
        startAt: 'Choose a time within one year from now',
      });
    });
  });

  it('without a sender, apply only the limits that hold for every sender', () => {
    expect(problems({ senderId: '', delaySeconds: 0, hourlyLimit: 5000 }, 'none')).toEqual({
      senderId: 'Choose who this is from',
    });
  });
});

describe('emptyCompose', () => {
  it('starts with the sender’s own limits, no recipients, and "now"', () => {
    expect(emptyCompose(sender)).toEqual({
      senderId: sender.id,
      recipients: [],
      subject: '',
      bodyHtml: '',
      delaySeconds: 2.5,
      hourlyLimit: 150,
      startAt: null,
    });
  });

  it('leaves the numbers empty when there is no sender to take them from', () => {
    const empty = emptyCompose(undefined);

    expect(empty.senderId).toBe('');
    expect(empty.delaySeconds).toBeNaN();
    expect(empty.hourlyLimit).toBeNaN();
  });
});

describe('hasWork', () => {
  it('is false for a form nobody has written in, whatever its sender and numbers', () => {
    expect(hasWork(emptyCompose(sender))).toBe(false);
    expect(hasWork({ ...emptyCompose(sender), delaySeconds: 30, hourlyLimit: 5 })).toBe(false);
    expect(hasWork({ subject: '   ', bodyHtml: '<p></p>' })).toBe(false);
  });

  it.each<Partial<ComposeValues>>([
    { subject: 'Hi' },
    { recipients: ['ada@example.com'] },
    { bodyHtml: '<p>Hello</p>' },
    { startAt: new Date('2026-10-08T09:00:00.000Z') },
  ])('is true once there is %j to lose', (written) => {
    expect(hasWork({ ...emptyCompose(sender), ...written })).toBe(true);
  });
});

describe('visibleTextOf', () => {
  it('is the text a reader would see', () => {
    expect(visibleTextOf('<p>Hi <strong>Ada</strong></p><ul><li>one</li></ul>')).toBe('Hi Adaone');
    expect(visibleTextOf('<p>&nbsp;</p>')).toBe('');
  });
});
