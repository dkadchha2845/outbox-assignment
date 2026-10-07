# Design

Status: tokens implemented (Task 13.3); every frame compared again in the fidelity pass (Task 19.1, section 2a) · 2026-10-08 · source: the Figma file linked in `CLAUDE.md`

This document is the bridge from the Figma to the code: what each design token is, which Figma element it was measured from, how it was measured, and how sure the measurement is. The tokens themselves are in [`frontend/src/styles/tokens.css`](../frontend/src/styles/tokens.css). Section 6 holds component measurements that later phases build from.

## 1. How the values were obtained

The Figma file is view-only. A viewer who is not signed in gets no inspect panel, and the Figma API refuses the file, so nothing could be read off as a number. Everything was measured from the rendered design in a browser.

| What | Method | Precision |
| --- | --- | --- |
| Sizes | Screenshots with the canvas zoomed so that one screenshot pixel is one design pixel (the browser pane scales pages by 0.78125, so that is Figma's 128%). Edges found by color run-lengths. | ±1 px |
| Small elements | The same at four times that (512%), where a 1 px border is four pixels wide and the inside of a text stroke is flat. | ±0.25 px |
| Type | Inter was loaded locally and each sample text measured on a canvas at every size from 9 to 42 px and every weight; the size and weight whose ink width and height equal the Figma's were taken. | Size exact; weight ±100 on short words |
| Colors | See below. | ±1 per channel, ±6 on the red channel of the two greens |
| Radii | The inset of an element's left edge on each row from its top corner. | ±2 px |

**The typeface is Inter.** That is not read from the file; it follows from the measurements. "To: John Smith" is 97 px wide in the Figma and 96.9 px in Inter at 14 px regular; the 39-character title of the detail view is 480 px in the Figma and 480.1 px in Inter at 24 px regular.

**Colors needed a correction.** A screenshot does not contain the values a page asked for: the capture is color-managed. A page that sets `#30993C` is captured as `#3A8C3A`, and mid greys come out about ten steps darker. So the values sampled from the Figma were not the design's values either. They were recovered by search: draw a candidate color in this application, capture it the same way, add the difference between what was captured and what the Figma's capture showed, and repeat. Three rounds brought every color to within one step. The check at the end is direct: the application, drawing the token, is captured as the same value the Figma is.

| Element | Figma, captured | This application, captured |
| --- | --- | --- |
| Login button fill (`primary`) | `#30993c` | `#31983c` |
| "Login with Google" fill (`primary-tint`) | `#e3f5e9` | `#e3f5e9` |
| Login input fill (`surface`) | `#f4f6f5` | `#f4f6f5` |
| Active sidebar item (`primary-tint`) | `#e3f5e9` | `#e3f5e9` |
| Search field (`surface`) | `#f4f6f5` | `#f4f6f5` |

The corrected values also explain themselves: most of them are Tailwind's standard palette, which a designer would plausibly have used (the time pill is orange-100 with an orange-200 border; the Sent pill is gray-100 with a gray-200 border; body text is within one step of gray-900). The green is not from that palette.

## 2. Comparison with the Figma

![Figma on the left, the same pieces rebuilt from tokens on the right](design/token-comparison.png)

Left: crops of the Figma at 1:1. Right: the same pieces built with nothing but the tokens, on the token sheet (`/tokens` on the development server, `frontend/src/pages/tokens/`), captured at the same scale. Differences that remain, all deliberate or outside the tokens:

- The avatar and the Google "G" are images in the Figma; the sheet shows a plain circle and no logo.
- The login card on the sheet is shorter because it has one input, not two. The real page is Phase 14, from the measurements in section 6.
- Text is rendered by the browser, not by Figma's rasterizer. With the platform's default smoothing it is as heavy as the Figma's; with `-webkit-font-smoothing: antialiased` it was visibly thinner, so that override is not used.

### Screens built so far

Each is the running application captured at one screenshot pixel per CSS pixel, beside the Figma at the same scale.

**Shell (Phase 14).** Signed in for real, with the name, address, and counts replaced by the Figma's sample text for the capture so that no personal data is in the image. Positions, measured in the browser, equal the Figma's: wordmark at (20, 20), user card at y = 59, Compose at 125, the two entries at 201 and 238, search field at (276, 21) and 672 × 38, filter and refresh centered at x = 974 and 1016. Three spacings were corrected by 3 to 6 px after the first capture (the user card sat low, the section label high, the icons to the right); the image was taken before the last of those corrections, which moved the "CORE" label and its entries down by 3 px.

![The Figma's shell above the application's](design/shell-comparison.png)

What differs, on purpose: the avatar is whatever Google supplies (initials if there is none); the chevron opens an account menu with "Sign out", which the Figma does not draw. The capture above is from Phase 14: since then the "ONB" wordmark has been replaced by the ReachInbox logo, and search and filter work (section 2a).

**Login (Phase 14).** The card, title, and "Login with Google" button are at the Figma's positions (card 496 wide, title's cap top 61 below the card's top, button 380 × 48 starting 127 below it). The Email and Password fields, the divider, and the green Login button are left out (PRD, OQ-1): the brief asks for Google sign-in only, and a form with nothing behind it would be a fake control. A line of text takes their place.

![The Figma's login card beside the application's](design/login-comparison.png)

**Email rows (Phase 15).** The application's own `EmailList`, given the Figma's sample rows at the Figma's width (1148 px), on the token sheet (`/tokens`). Measured in the browser: row 56 high with a 1 px `line-soft` divider, "To: …" 24 from the row's left, pill 231 from the left and 24 high with a 12 px clock, subject 6 px after the pill in 14 px medium, preview in `placeholder`. The time pill is 120.5 px wide against the Figma's 121 ± 1.

![The Figma's rows above the application's, for both views](design/rows-comparison.png)

What differs, on purpose: the star at the end of the Figma's row is left out (PRD, OQ-3), and its place holds the one required value the Figma's row does not show: the status on a scheduled row ("Scheduled", "Sending", "Rescheduled"), the time on a sent one. The Figma's rows name a person; the application has only the address, so that is what follows "To:". A failed email has a "Failed" pill in `danger` on `danger-tint`, which the Figma does not draw.

**Email detail (Phase 15).** A real email sent through Ethereal, with the generated mailbox replaced by a sample address for the capture. Measured in the browser against the Figma's frame: back arrow at x = 16 (Figma 17) and the title at x = 50 (51) with its centre at y = 35; the user's picture at the top right; the initial avatar 40 px at (200, 88); the sender's name at x = 256 with its centre at y = 100 and the line under it at y = 128; the date right-aligned at x = 1240; the body from x = 256, its first line at y = 162 to 186, 20 px between paragraphs.

![The Figma's detail view above the application's](design/detail-comparison.png)

What differs, on purpose: the Figma shows a received email ("to me"), and this is one the user sent, so the line names the recipient and the right-hand side carries its status with the date. Star, archive, and delete are left out (PRD, OQ-3), and so are attachments (OQ-2). Under the body is a "Delivery" section the Figma has no counterpart for: status, times, attempts, message ID, and the link to the message on Ethereal (FR-26). A failed email has a `danger-tint` note above its body with the reason.

**States the Figma does not draw (Phase 15).** Loading is skeleton rows in `surface`, in the real rows' geometry. Empty and error are a centred icon on a `surface` (or `danger-tint`) disc, a 16 px semibold title, a line of `muted` text, and an action drawn as the outlined green button. The Sent view's status filter is three small pills, the active one on `primary-tint` like the active sidebar item; it appears only once something has failed. Page controls are a range ("26–50 of 785") in `muted` and two chevrons in `icon`, at the bottom right, only when there is more than one page.

**Compose (Phase 16).** Measured in the browser on a 1440 px window, against the Figma's frames: title at x = 50 with its centre at y = 35; Send 101 × 36 with its right edge at x = 1424 and the clock to its left; labels at x = 200 and fields at x = 254; the From select 38 high centred at y = 109; the To row from y = 137 to 193 and Subject from 193 to 249, each with a 1 px `line` rule under it; the number boxes 71 × 40 at (372, 259) and (558, 259), the Figma's being at 372 and 556; the editor area from (200, 315), 1040 × 474, on `surface-sunken` with radius 10 and a white toolbar 42 high in it; chips 28 high with a `primary` border on `primary-tint`, 4 px apart, three shown and the rest as "+N"; the Send Later popover at (1104, 75), 320 wide, radius 12, with `shadow-popover`, presets 35 px apart, Done 86 × 34 (the Figma's popover is at (1102, 75)).

![The Figma's two Compose frames above the application's](design/compose-comparison.png)

What differs, on purpose:

- The toolbar is above the message, not under its first line (D-58), so with an empty editor the placeholder and the toolbar are in the opposite order to the Figma's.
- The paperclip and the attachment under the editor are left out (PRD, OQ-2). In the toolbar, "Remove formatting" stands where the Figma has what looks like line spacing, which the server's allowlist cannot carry.
- A chip has a small remove button, which the Figma does not draw. The number boxes start with the chosen sender's limits in them, where the Figma shows the placeholder "00".
- The popover's date field is the browser's own, so it reads "dd/mm/yyyy, --:--" in the browser's format where the Figma has "Pick date & time"; that text is the field's label for a screen reader. A line under the presets names the time zone, and "Send now instead" appears once a time is set.
- Under the To row, after an upload, is a summary the Figma has no counterpart for (FR-11): the file, the server's three counts, and the rows it left out.
- The schedule summary (FR-12) and "Discard this email?" are dialogs in the popover's idiom: white, radius 12, the same shadow, a text button and an outlined one. The confirmation toast is `ink` with white text at the bottom of the window.

**Integrations (Phase 18).** Not in the Figma (PRD, section 8). The section is made of what the Figma's sidebar already has: a label set exactly as "CORE" is (11 px medium, uppercase, `faint`), 24 px under the last entry; a row of the entries' height and inset (36 high, 16 from the left, a 16 px icon, 14 px `ink-soft`); and, where an entry has its count, a 24 px pill. "Connected" is the "Sent" pill. "Connect" and "Reconnect" are the Compose button at pill size: a 1 px `primary` border, with the text in `primary-strong` because it is 12 px and has to pass 4.5:1. Lines under the row start where the row's label starts (44 px) in 12 px `muted`; a failure is in `danger`, and the reason for a failed connection is on `danger-tint` with radius 10. The icon is lucide's `Hash`, in the row's color like the clock and the paper plane: the library has no brand marks, and a colored logo would be the only color in the sidebar besides the active entry.

![The sidebar with Slack not connected, connected, and revoked](design/integrations.png)

## 2a. Fidelity pass (Task 19.1, 2026-10-08)

All seven frames of the Figma, captured from the file on 2026-10-08 at 40% zoom, beside the application at 1440 × 900 with sample data. Positions were measured in the browser (`getBoundingClientRect` at 1440 × 900, device pixel ratio 1) and compared with the Figma measurements of section 6.

![The Figma's seven frames, each beside the application](design/frames-comparison.png)

Every difference found, by frame. "Fixed" means changed in this task; "kept" means deliberate, with where the reason is recorded.

**All frames**

| Difference | Outcome |
| --- | --- |
| Five class names in use named no token and therefore drew nothing: `bg-background`, `hover:bg-hover`, `border-divider`, `shadow-xl` (the filter popover had no shadow at all), and a width written in pixels. | Fixed. `tokens.test.ts` now fails on any `bg-`, `text-`, `border-`, `outline-`, `fill-`, `stroke-`, `decoration-`, `shadow-`, or `rounded-` class whose name is not a token; it found exactly these. |

**Login**

| Difference | Outcome |
| --- | --- |
| A 64 px header with the logo above the card. The Figma's frame has none. | Kept: the owner's addition. The card is centered in the space under it, so it sits 32 px lower than the Figma's. Its own measurements are unchanged: 496 wide; the Google button 380 × 48, 127 below the card's top. |
| No Email and Password fields, divider, or green Login button. | Kept (PRD, OQ-1; D-54). |

**Homepage, Scheduled and Sent**

| Difference | Outcome |
| --- | --- |
| The Figma's "ONB" wordmark (73 × 30) is the ReachInbox logo (138 × 24). | Kept: the owner's choice of the product's own mark. It is one component (`Logo`), an asset imported from `src/assets/`, used here and on the login page. |
| The logo's bottom margin had moved everything under it down by 9 px: user card at y = 68, Compose at 134, the entries at 213 and 250. | Fixed. The logo is centered in the wordmark's 30 px box at (20, 20). Measured again: user card 59, Compose 125, "CORE" 184, entries 204 and 241, as before the change. |
| The filter icon was three lines (`ListFilter`). The Figma's, read at 200%, is a funnel. | Fixed: lucide's `Funnel`, 18 px, centered at x = 974 as before. Refresh already matched (a clockwise arrow at x = 1016). |
| The filter popover, which the Figma does not draw, was 340 px wide with a border, no shadow, and a solid green "Apply" with white text (3.2:1). | Fixed: rebuilt as the Figma's one popover is ("Send Later"): 320 wide, radius 12, `shadow-popover`, a 16 px title, underlined fields, "Cancel" as text and "Done" outlined. The funnel is `primary` while a filter is set, as the clock in Compose is once a time is chosen. |
| Words matching a search were bold `primary` on `primary-tint` (2.9:1). | Fixed: `ink` on `primary-tint` (16:1), regular weight, in a `mark`. The Figma draws no search results. |
| Rows show an address where the Figma shows a name, and the status or time where it shows a star. Search field 672 × 38 at (276, 21); rows 56 high from y = 75, the pill 231 px from the row's left: all as measured in Phase 15. | Kept (PRD, OQ-3). |
| The avatar is initials on `avatar` where the Figma has a photograph; "INTEGRATIONS" is under "CORE". | Kept (section 2, Shell and Integrations). |

**Homepage, email detail**

| Difference | Outcome |
| --- | --- |
| The line under the name reads "to" and the recipient; the right side carries the status pill with the date; a "Delivery" section follows the body; no star, archive, delete, or attachments. Back arrow, title (x = 50, centre y = 35), avatar, name, and body are at the positions measured in Phase 15. | Kept (section 2, Email detail; PRD, OQ-2 and OQ-3). Nothing in this view had changed since. |

**Compose New Email (1), (2), (3)**

| Difference | Outcome |
| --- | --- |
| The toolbar is above the message; "Remove formatting" stands where the Figma has line spacing; no paperclip and no attachment under the editor; a chip has a remove button; the number boxes hold the sender's limits where the Figma shows "00"; the date field is the browser's own; a line names the time zone. | Kept (section 2, Compose; D-58; PRD, OQ-2). Nothing in this view had changed since Phase 16. |

## 2b. Off the design width (Task 19.3, 2026-10-08)

The Figma defines 1440 px and nothing else. Narrower layouts follow from its structure; nothing new is designed.

![Scheduled, Compose, and an email at 768, 1024, and 1440 px, the drawer, and a search with no match](design/responsive.png)

| Width | What changes |
| --- | --- |
| 1440 | The Figma's layout. |
| 1024 to 1439 | The same. The search field, which is 672 px at 1440, gives up width (655 at 1024); a row's subject and preview are cut sooner. Compose and the detail view keep their column and lose their side margins. |
| Below 1024 | The sidebar leaves the page and becomes a drawer, opened by a menu button at the start of the top bar: the same sidebar, in a panel over the page, as a Radix dialog. The list has the whole width. At 768 the subject column is 278 px, where with the sidebar kept it was under 20. |

Measured in the browser at each width on Scheduled, Compose, and an email: the document is never wider than the window (no horizontal scroll). One sidebar exists at a time, chosen by a media query, not two with one hidden: a hidden copy would still be a second set of every link.

A long address or subject is cut with an ellipsis in a row (the address at 231 px, the subject at 70% of what is left) and given in full in a tooltip; a long title is cut in the page header; the user's name and address, and the Slack workspace and channel, are cut in the sidebar.

**States, the same in every view.** A list that is loading is skeleton rows in the real rows' geometry. A list with nothing in it, and a search that matches nothing, are the same component (an icon on a `surface` disc, a 16 px semibold title, a line of `muted` text, the outlined button): "Nothing scheduled" with "Compose", or "No emails match" with "Clear search". A request that failed is the same component in `danger`, with "Retry", and when what failed was a search, "Clear search" beside it as a text button. The words of a search are never repeated in a message: they are in the search field.

## 3. Colors

| Token | Value | Figma element | Notes |
| --- | --- | --- | --- |
| `canvas` | `#ffffff` | Background of every frame | |
| `surface` | `#f5f7f6` | User card, search field, inputs on the login card | A grey with a trace of green. |
| `surface-neutral` | `#f5f5f5` | "From" select in Compose | Neutral, unlike `surface`. |
| `surface-sunken` | `#fafafa` | Editor area in Compose | |
| `line` | `#e8e8e8` | Underlines of the To and Subject fields, login card border, number boxes | |
| `line-soft` | `#f5f5f5` | Dividers between email rows | |
| `ink` | `#121726` | Subjects, names, titles, labels | Within one step of Tailwind gray-900. Chips and the From value are pure black in the Figma and use `black`. |
| `ink-soft` | `#4b5563` | "Sent" pill text, popover items | Tailwind gray-600. |
| `muted` | `#6c717a` | Email under the user's name, "to me", sender address, dates | Sampled from thin text, which reads lighter than it is; the true value may be Tailwind gray-500. |
| `placeholder` | `#a1a1a1` | Placeholders, the body preview in a row | |
| `faint` | `#b5b5b5` | "CORE", "or sign up through email" | |
| `icon` | `#9ba0a8` | Chevrons, filter, refresh, star | |
| `primary` | `#0aa63d` | Login button fill; borders and text of Compose, Send, Done; chip borders; "Upload List" | The red channel is poorly determined (anything from `06` to `16` captures the same), because the display cannot show a green this pure. |
| `primary-tint` | `#e5f7eb` | Active sidebar item, "Login with Google", recipient chips | |
| `avatar` | `#13c94e` | Initial avatar in the detail view | Same caveat on the red channel. |
| `time` | `#c3370f` | Text and clock of the time pill | Close to Tailwind orange-700, but measurably redder. |
| `time-tint` | `#ffedd5` | Fill of the time pill | Tailwind orange-100. |
| `time-line` | `#fed7aa` | Border of the time pill | Tailwind orange-200. |
| `sent-tint` | `#f3f4f6` | Fill of the "Sent" pill | Tailwind gray-100. |
| `sent-line` | `#e5e7eb` | Border of the "Sent" pill | Tailwind gray-200. |

### Added: not in the Figma

The Figma shows no hover, focus, disabled, or error state, and no failed email. These are derived from the tokens above and are the only colors without a Figma element behind them.

| Token | Value | For | Derivation |
| --- | --- | --- | --- |
| `primary-strong` | `#07802f` | Green text the application adds, and hover and pressed states of green controls | `primary`, darkened until 12 px text in it passes 4.5:1 on white, on `surface`, and on `primary-tint` (Task 19.2; it was `#088531`, which gave 4.3:1 on `primary-tint`). |
| `danger` | `#c3370f` | Failed emails, validation errors | The time pill's red: the only red in the design. |
| `danger-tint` | `#fdece7` | Background of an error message | `danger` at low strength. |
| `text-heading` | 20 / 28 | A second-level heading inside an email's body | Between `text-base` and `text-title`. The Figma shows no heading in a message. |

Focus is shown with a 2 px `primary` outline on keyboard focus only.

**Contrast** (WCAG 2.1; AA needs 4.5:1 for text of this size, 3:1 for large text and for the parts of a control):

| Pair | Ratio | Where | AA for small text |
| --- | --- | --- | --- |
| `ink` on white | 17.9:1 | Almost everything | Passes |
| `ink-soft` on `sent-tint` | 6.9:1 | "Sent" pill | Passes |
| `muted` on white / on `surface` | 4.9:1 / 4.6:1 | Secondary text | Passes |
| `time` on `time-tint` | 4.7:1 | Time pill | Passes |
| `primary-strong` on white / on `surface` / on `primary-tint` | 5.1:1 / 4.7:1 / 4.6:1 | Green text the application adds ("Connect", "Send test message"), also when hovered | Passes |
| `danger` on white / on `danger-tint` | 5.4:1 / 4.7:1 | Failures | Passes |
| `ink-soft` on `primary-tint` | 6.5:1 | The count on the active sidebar entry | Passes (it was `muted`, 4.4:1; changed in Task 19.2) |
| `primary` on white, white on `primary` | 3.2:1 | "Compose", "Send", "Done", "Upload List", the Login button's label | Fails; passes for large text and for control outlines |
| white on `avatar` | 2.2:1 | Initials on the green avatar | Fails |
| `placeholder` on white | 2.6:1 | Placeholders, the body preview in a row | Fails |
| `faint` on white | 2.1:1 | "CORE", and "INTEGRATIONS" beside it | Fails |
| `icon` on white | 2.6:1 | Chevrons, filter, refresh (3:1 is asked of an icon) | Fails |

The last five are the Figma's own choices and are followed as drawn, with three limits: nothing a user needs in order to act is shown only in `placeholder` or `faint` (a placeholder never stands in for a label, and the preview repeats what the detail view shows in `ink`); every icon that is a control has a name and a 32 px target; and text that the application adds itself passes. "INTEGRATIONS" is the one addition that does not: it is set as "CORE" is, because two section labels in one sidebar in two greys would be a difference of its own. The detail view's "DELIVERY" label, which stands alone, is `muted`.

`styles/contrast.test.ts` computes every one of these ratios from `tokens.css`: the passing pairs must stay at 4.5:1 or more, and the five that fail are listed there, so that a sixth cannot join them unnoticed. axe, run in a real browser on the five signed-in screens (2026-10-08), reports these pairs under `color-contrast` and nothing else.

## 4. Type

Inter, self-hosted through `@fontsource-variable/inter`, so no request leaves for a font service.

| Token | Size / line | Weight in the Figma | Figma element | Measured |
| --- | --- | --- | --- | --- |
| `text-display` | 38 / 48 | 700, tracking −0.01em | "Login" | 97 × 37 px; Inter gives 96.7 × 37.4 |
| `text-title` | 24 / 32 | 400 | "Compose New Email", the subject in the detail view | 480 px; Inter gives 480.1 |
| `text-base` | 16 / 24 | 400; 600 for the sender's name | From value, To placeholder, "Upload List", "Login with Google" (tracking −0.02em), "Amanda Clark" | 180 px; Inter gives 179.8 |
| `text-body` | 15 / 24 | 400 | Body of an email, editor placeholder | 125 px; Inter gives 126 |
| `text-sm` | 14 / 20 | 400; 500 for subjects; 600 for the active sidebar item | Nearly all interface text: rows, labels, buttons, popover, search | 97 px; Inter gives 96.9 |
| `text-xs` | 12 / 16 | 500 in pills; 400 for counts | Time pill, "Sent" pill, sidebar counts | 87 px; Inter gives 86.3 at 600, 85.0 at 500 |
| `text-label` | 11 / 16 | 500, uppercase, tracking 0.02em | "CORE" | 29 px; Inter gives 29.0 |
| `text-2xs` | 10 / 14 | 400 | Email address under the user's name | 112 px; Inter gives 112.5 |

Uncertain: on a short word, one weight step changes the width by about half a pixel, which is the limit of the measurement. Pill text measures nearer 600 and looks nearer 500 beside the Figma; 500 is used. Outlined buttons ("Compose", "Send") measure 400.

## 5. Shape

| Token | Value | Figma element |
| --- | --- | --- |
| `rounded-sm` | 6 px | "From" select |
| `rounded-md` | 8 px | Number boxes ("Delay between 2 emails", "Hourly Limit") |
| `rounded-lg` | 10 px | Buttons and inputs on the login card, editor area |
| `rounded-xl` | 12 px | Sidebar items, login card, popover |
| `rounded-2xl` | 16 px | User card |
| `rounded-full` | pill | Time and Sent pills, chips, search field, Compose, Send, Done |
| `shadow-popover` | `0 0 0 1px rgb(0 0 0 / 6%), 0 4px 16px rgb(0 0 0 / 10%)` | "Send Later" popover: a hairline, and a shadow that reaches about 8 px below it and 4 px to the sides |

Borders are 1 px throughout. Nothing else in the Figma has a shadow.

## 6. Measurements for the screens to come

Frames are 1440 × 900. All values in design pixels, ±1.

**Shell (Scheduled and Sent).** Sidebar content from x = 8 to 244 (236 wide); main content starts at x = 276. Wordmark "ONB" 73 × 30 at (20, 20). User card 236 × 56 at y = 59, radius 16, avatar 36. Compose button 236 × 36, 11 px below the card, 1 px `primary` border. "CORE" label 28 px below that. Sidebar items 236 × 36, radius 12, icon 16, count right-aligned. Search field height 38, full radius, starting 21 px from the top. Filter and refresh icons to its right.

**Email row.** Height 56, divided by 1 px `line-soft`. "To: …" at x = 24 from the row's left. Pill 231 px from the row's left (`--size-row-lead`), height 24, 1 px border, clock icon 12. Subject 6 px after the pill, then the preview in `placeholder`. Star icon at the far right.

**Login.** Card 496 wide, about 493 high, 1 px `line` border, radius 12, centered. Inner width 380. From the card's top: title's cap top at 61; "Login with Google" (48 high, radius 10) 30 below the title; divider text 23 below; Email input (56 high, radius 10) 33 below; Password 12 below; Login button (48 high) 29 below; 52 to the card's bottom.

**Compose.** Full page, no sidebar. Back arrow at x = 17, title at x = 51 with its cap top at y = 27. Label column at x = 200; fields at x = 255. "From" select 221 × 38, radius 6. To and Subject are underlined fields, 56 px apart. Number boxes 71 × 40, radius 8. Editor area from x = 200, radius 10, `surface-sunken`; toolbar a white pill 42 high inside it. Top right: paperclip, clock, then Send (101 × 36, outlined, full radius). Chips 28 high, `primary` border, `primary-tint` fill, 14 px black text, 4 px apart.

**Send Later popover.** 320 wide, radius 12, `shadow-popover`. Title 16 px. "Pick date & time" underlined. Four presets 35 px apart. Cancel (text) and Done (86 × 34, outlined) at the bottom right.

**Detail.** Full page, no sidebar. Title 24 px with a back arrow. Initial avatar 40, `avatar` fill. Sender name 16 px semibold, address and date in `muted`. Body 15 px. Star, archive, delete icons and the user's avatar at the top right.

## 7. Rules

- Images that carry their own colors (the Google mark, a user's avatar) are assets, not tokens: they live in `frontend/src/assets/` or come from the user's account.
- A capture committed to the repository shows sample text, never a real user's name or address.
- A color, a font size, a radius, or a shadow is written in `tokens.css` and nowhere else. The theme switches Tailwind's own palette and scales off, and `tokens.test.ts` fails on a hex value, an `rgb()`, a Tailwind palette class, or an arbitrary color class anywhere else in `frontend/src`.
- A token is added only with a Figma element to point to, or in the "added" table above with its derivation.
- `cn()` (`frontend/src/lib/cn.ts`) knows the project's text sizes. A new `--text-*` token must be added to its list, or a size and a color in the same `className` will be taken for a conflict.
