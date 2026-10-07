import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useEditorState, type Editor } from '@tiptap/react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronsUpDown,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  TextQuote,
  Type,
  Underline,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

const SIZES = [
  { label: 'Normal text', level: 0 },
  { label: 'Small heading', level: 3 },
  { label: 'Heading', level: 2 },
  { label: 'Large heading', level: 1 },
] as const;

const ALIGNMENTS = [
  { label: 'Align left', value: 'left', icon: AlignLeft },
  { label: 'Align center', value: 'center', icon: AlignCenter },
  { label: 'Align right', value: 'right', icon: AlignRight },
  { label: 'Justify', value: 'justify', icon: AlignJustify },
] as const;

const button =
  'flex h-7 shrink-0 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-surface disabled:text-line disabled:hover:bg-transparent';

function Tool({
  label,
  icon: Icon,
  onClick,
  active,
  disabled = false,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  /** For a format that is on or off. Left out for an action such as Undo. */
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      // The click must not take the selection out of the text it is about to format.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(button, 'w-7', active && 'bg-surface text-ink')}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-line" />;

/** One of the two small menus of the toolbar: an icon with the Figma's up-and-down chevrons. */
function ToolMenu({
  label,
  icon: Icon,
  children,
}: {
  label: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        title={label}
        className={cn(button, 'gap-0.5 px-1.5')}
      >
        <Icon className="size-4" aria-hidden />
        <ChevronsUpDown className="size-3 text-icon" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 min-w-44 rounded-xl bg-canvas p-1.5 shadow-popover"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const menuItem =
  'flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-sm text-ink outline-none select-none data-[highlighted]:bg-surface data-[state=checked]:font-semibold';

/**
 * The editor's toolbar, in the Figma's order: undo and redo; text size; bold,
 * italic, underline; alignment; the lists, indent, and quote; strikethrough.
 * Everything on it produces HTML that the server's allowlist keeps, so
 * nothing the user formats is lost when the email is stored.
 */
export function EditorToolbar({ editor }: { editor: Editor }) {
  // Which buttons are lit follows the cursor. This re-renders the toolbar, and only it, when that changes.
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      underline: current.isActive('underline'),
      strike: current.isActive('strike'),
      bulletList: current.isActive('bulletList'),
      orderedList: current.isActive('orderedList'),
      blockquote: current.isActive('blockquote'),
      level: ([1, 2, 3] as const).find((level) => current.isActive('heading', { level })) ?? 0,
      align:
        ALIGNMENTS.find(({ value }) => current.isActive({ textAlign: value }))?.value ?? 'left',
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
      canIndent: current.can().sinkListItem('listItem'),
      canOutdent: current.can().liftListItem('listItem'),
    }),
  });
  const run = () => editor.chain().focus();
  const alignment = ALIGNMENTS.find(({ value }) => value === state.align) ?? ALIGNMENTS[0];

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex h-[2.625rem] items-center overflow-x-auto rounded-full bg-canvas px-3"
    >
      <Tool
        label="Undo"
        icon={Undo2}
        disabled={!state.canUndo}
        onClick={() => run().undo().run()}
      />
      <Tool
        label="Redo"
        icon={Redo2}
        disabled={!state.canRedo}
        onClick={() => run().redo().run()}
      />
      <Divider />

      <ToolMenu label="Text size" icon={Type}>
        <DropdownMenu.RadioGroup
          value={String(state.level)}
          onValueChange={(value) => {
            const level = Number(value) as 0 | 1 | 2 | 3;
            if (level === 0) run().setParagraph().run();
            else run().setHeading({ level }).run();
          }}
        >
          {SIZES.map(({ label, level }) => (
            <DropdownMenu.RadioItem key={level} value={String(level)} className={menuItem}>
              {label}
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </ToolMenu>
      <Divider />

      <Tool label="Bold" icon={Bold} active={state.bold} onClick={() => run().toggleBold().run()} />
      <Tool
        label="Italic"
        icon={Italic}
        active={state.italic}
        onClick={() => run().toggleItalic().run()}
      />
      <Tool
        label="Underline"
        icon={Underline}
        active={state.underline}
        onClick={() => run().toggleUnderline().run()}
      />
      <Divider />

      <ToolMenu label="Alignment" icon={alignment.icon}>
        <DropdownMenu.RadioGroup
          value={state.align}
          onValueChange={(value) => run().setTextAlign(value).run()}
        >
          {ALIGNMENTS.map(({ label, value, icon: Icon }) => (
            <DropdownMenu.RadioItem key={value} value={value} className={menuItem}>
              <Icon className="size-4 text-icon" aria-hidden />
              {label}
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </ToolMenu>
      <Divider />

      <Tool
        label="Numbered list"
        icon={ListOrdered}
        active={state.orderedList}
        onClick={() => run().toggleOrderedList().run()}
      />
      <Tool
        label="Bulleted list"
        icon={List}
        active={state.bulletList}
        onClick={() => run().toggleBulletList().run()}
      />
      <Tool
        label="Indent less"
        icon={IndentDecrease}
        disabled={!state.canOutdent}
        onClick={() => run().liftListItem('listItem').run()}
      />
      <Tool
        label="Indent more"
        icon={IndentIncrease}
        disabled={!state.canIndent}
        onClick={() => run().sinkListItem('listItem').run()}
      />
      <Tool
        label="Quote"
        icon={TextQuote}
        active={state.blockquote}
        onClick={() => run().toggleBlockquote().run()}
      />
      <Tool
        label="Remove formatting"
        icon={RemoveFormatting}
        onClick={() => run().unsetAllMarks().clearNodes().run()}
      />
      <Divider />

      <Tool
        label="Strikethrough"
        icon={Strikethrough}
        active={state.strike}
        onClick={() => run().toggleStrike().run()}
      />
    </div>
  );
}
