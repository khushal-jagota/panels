# DESIGN.md — how Panels looks

The values live in `assets/tokens.css`. The timings of motion live in `web/src/lib/motion/timings.ts`, and a script copies them into `tokens.css`. This page says what the values are for. [Khushal's decisions](docs/invariants.md) win over it.

**Two themes.** Dark is the default look. The one light theme is warm paper in the spirit of Claude's light mode (Khushal, 19 December), with no variants. `tokens.css` gives each color token its dark value in `:root` and its light value under `:root[data-theme="light"]`. On paper the color steps turn round: deep is a pale wash of the fill, and light is darker than the fill. Pages take a step through `colourStep`, which reads the light step first. The avatars always use the dark steps.

## Surfaces

- `--surface-1` is the main plane, and `--surface-2` is the plane for cards, controls and the human message bubble. `--surface-rail` fills the sidebar bubbles.
- `--surface-raised` is the one floating plane, for popovers, menus, tooltips and previews.
- `--surface-recessed` is for wells, editors, code and lasting selections. `--surface-ink` is the dark conversation band.
- **The key is the one desktop hover.** A thing under the pointer rises 1px like a key, and a press pushes it in. A selected thing is held down. The last section of `assets/app.css` lists what rises, and a component does not paint its own desktop hover. Toggles, switches, tables, links in text and images keep their own.
- `--interaction-hover` is a translucent layer over the element's own surface, for the phone layout and the keyboard's mark in a list. `--scrim` dims what is behind an open layer.
- Use space before lines. Keep a divider or a border only where it is necessary.

## Principles

1. **Omit, then omit again.** Cut labels, chrome and "helpful" text. If a control needs an instruction, redesign it.
2. **One accent, one meaning.** `--accent-bright` means that a person is needed. In a sidebar card, the marks that need you take the card's color instead.
3. **Different things look different.** The human's message is a contained bubble, and the agent's is bare prose.
4. **Feedback for anything that waits.** Never leave a surface frozen and silent.
5. **Use the shared scales.** Type, tone, radius and spacing come from tokens. Hierarchy comes from tone before size. There is one button (`Button.svelte`), one segmented control (`SegmentedControl.svelte`) and one focus ring.
6. **One sans voice.** Content and controls use `--font-ui`. Code, diffs and tool output use monospace. Review's count uses condensed Archivo.

## Character in the frame

Working surfaces stay quiet. Khushal's character lives in the frame: the seams, the dark ground between the panels, and short moments.

- **Deep colors, never dusty.** Each character color is a token.
- **Each Manager owns a color.** Its avatar, page, Tickets and Review cards share it. The Boss has one too.
- **One solid color.** The seams show one step of one color. `StageSeams.svelte` alone moves them, and each change crossfades.
- **Reward on action.** In Review, the seams pulse in the Manager's color when a card lands after Approve or Skip.
- **The bright set.** Buttons, icons and moments keep one bright color each, outside the steps.
- **Controls under the pointer** rise like the other keys. A ready Send turns cobalt, Stop turns pink, and Approve and Send it back turn cobalt.
- **Charts use the shared series palette.**

## Colour steps

Each color has five steps of one depth, darkest first: **deep** (the gutter), **rest** (a small mark at rest), **lit** (a mark pointed at, open or unread), **fill** (the swatch, and a sidebar mark that needs you) and **light** (the felt highlights). Each step has a token, `--colour-<name>-<step>`. A fade within one color moves along its steps.

## Motion

Each move on web, desktop and iPhone takes one of three timings, on one plain ease-out curve.

| Timing | Duration | For |
|---|---|---|
| state | 150 ms | a small change in place |
| move | 250 ms | anything that moves or changes size |
| colour | 350 ms | color over a large area |

- Nothing bounces or overshoots. A new target starts a fresh move from where the thing is.
- CSS uses the `--timing-*` tokens. A web test refuses a timing written anywhere else.
- Loading never moves what is shown. A placeholder takes the size of what comes, when that size is known. A file has no known shape, so one small ring turns in its place (`FileWait.svelte`).
- A swiped page in the Mac app follows the fingers, and ends on the move timing from where it is.
- Reduced motion keeps the colors and puts each move at its end at once.
