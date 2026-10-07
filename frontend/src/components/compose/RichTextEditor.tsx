import { TextAlign } from '@tiptap/extension-text-align';
import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import { cn } from '../../lib/cn';
import { EditorToolbar } from './EditorToolbar';

/**
 * What the editor can write is what the server keeps
 * (backend/src/modules/campaigns/html.ts): paragraphs, three levels of
 * heading, lists, quotes, bold, italic, underline, strikethrough, links, and
 * the alignment of a paragraph or heading. The starter kit's other formats
 * (code, code blocks, horizontal rules) are switched off: the server would
 * remove them, and the user would have formatted something that is not sent.
 */
const extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    code: false,
    codeBlock: false,
    horizontalRule: false,
    // Would keep an empty paragraph after a closing list, quote, or heading, and send it.
    trailingNode: false,
    // An address typed or pasted becomes a link. A click in the editor edits it; it does not follow it.
    link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] },
  }),
  TextAlign.configure({ types: ['heading', 'paragraph'] }),
  Placeholder.configure({ placeholder: 'Type Your Reply...' }),
];

/**
 * The message, as rich text: the Figma's sunken area with its white toolbar.
 *
 * The Figma draws the toolbar under the first line of the message. Here it is
 * above the message, where it stays put while the message grows under it
 * (docs/DECISIONS.md, D-58).
 *
 * Formatting works from the toolbar and from the keyboard (Ctrl or Cmd with
 * B, I, U, Z, and the rest of Tiptap's defaults).
 */
export function RichTextEditor({
  value,
  onChange,
  onBlur,
  invalid = false,
  describedBy,
}: {
  /** The message as HTML. Read once, when the editor starts. */
  value: string;
  /** The message as HTML, or `''` when there is nothing in it. */
  onChange: (html: string) => void;
  onBlur?: () => void;
  invalid?: boolean;
  /** The ID of the element that holds this field's error. */
  describedBy?: string;
}) {
  const editor = useEditor({
    extensions,
    content: value,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Message',
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        class: 'email-body min-h-[22rem] outline-none',
      },
    },
    // An editor with nothing in it still holds an empty paragraph. To the form that is no message.
    onUpdate: ({ editor: current }) => onChange(current.isEmpty ? '' : current.getHTML()),
    onBlur: () => onBlur?.(),
  });

  return (
    <div
      className={cn(
        'min-h-[29.625rem] rounded-lg border bg-surface-sunken p-4',
        invalid ? 'border-danger' : 'border-transparent',
      )}
      // A click on the empty part of the area, below the text, puts the cursor at its end.
      onClick={(event) => {
        if (event.target === event.currentTarget) editor.chain().focus('end').run();
      }}
    >
      <EditorToolbar editor={editor} />
      <EditorContent editor={editor} aria-invalid={invalid} className="mt-4 px-1" />
    </div>
  );
}
