/**
 * The tokens shown on the token sheet, with the Figma element each one was
 * measured from. The values are not repeated here: the sheet reads them from
 * the stylesheet, so it shows what the application actually uses.
 */
export interface ColorToken {
  /** The custom property, without the `--color-` prefix. */
  name: string;
  /** Where it is in the Figma, or "added" for a state the Figma does not show. */
  source: string;
}

export const COLOR_GROUPS: { title: string; tokens: ColorToken[] }[] = [
  {
    title: 'Surfaces and lines',
    tokens: [
      { name: 'canvas', source: 'Page background' },
      { name: 'surface', source: 'User card, search field, login inputs' },
      { name: 'surface-neutral', source: '"From" select' },
      { name: 'surface-sunken', source: 'Editor area' },
      { name: 'line', source: 'Field underlines, card border' },
      { name: 'line-soft', source: 'Row dividers' },
    ],
  },
  {
    title: 'Text',
    tokens: [
      { name: 'ink', source: 'Subjects, names, titles' },
      { name: 'ink-soft', source: '"Sent" pill text' },
      { name: 'muted', source: 'Email under the name, dates' },
      { name: 'placeholder', source: 'Placeholders, previews' },
      { name: 'faint', source: '"CORE" label' },
      { name: 'icon', source: 'Chevron, filter, star' },
    ],
  },
  {
    title: 'Green',
    tokens: [
      { name: 'primary', source: 'Login button, Compose border' },
      { name: 'primary-tint', source: 'Active item, chips' },
      { name: 'avatar', source: 'Initial avatar' },
      { name: 'primary-strong', source: 'Added: hover' },
    ],
  },
  {
    title: 'Pills',
    tokens: [
      { name: 'time', source: 'Time pill text' },
      { name: 'time-tint', source: 'Time pill fill' },
      { name: 'time-line', source: 'Time pill border' },
      { name: 'sent-tint', source: '"Sent" pill fill' },
      { name: 'sent-line', source: '"Sent" pill border' },
      { name: 'danger', source: 'Added: failures' },
      { name: 'danger-tint', source: 'Added: failures' },
    ],
  },
];

export const TYPE_SAMPLES: { className: string; spec: string; sample: string }[] = [
  { className: 'text-display font-bold tracking-snug', spec: '38 / 700', sample: 'Login' },
  { className: 'text-title', spec: '24 / 400', sample: 'Compose New Email' },
  {
    className: 'text-heading font-semibold',
    spec: '20 / 600',
    sample: 'Added: heading in a message',
  },
  { className: 'text-base font-semibold', spec: '16 / 600', sample: 'Amanda Clark' },
  { className: 'text-base', spec: '16 / 400', sample: 'oliver.brown@domain.io' },
  { className: 'text-body', spec: '15 / 400', sample: 'Hey Oliver,' },
  { className: 'text-sm font-semibold', spec: '14 / 600', sample: 'Scheduled' },
  { className: 'text-sm font-medium', spec: '14 / 500', sample: 'Re: Project Update' },
  { className: 'text-sm', spec: '14 / 400', sample: 'To: John Smith' },
  { className: 'text-xs font-medium', spec: '12 / 500', sample: 'Tue 9:15:12 AM' },
  { className: 'text-label font-medium tracking-wide uppercase', spec: '11 / 500', sample: 'Core' },
  { className: 'text-2xs', spec: '10 / 400', sample: 'oliver.brown@domain.io' },
];

export const RADII = ['sm', 'md', 'lg', 'xl', '2xl', 'full'] as const;
