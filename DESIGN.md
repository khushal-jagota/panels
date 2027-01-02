# DESIGN.md — the planner's visual language

The *values* live in `assets/tokens.css` (the only place a colour, radius, spacing step,
or type size is written — never hardcode one). The pace of every move is written once, as three
timings in `web/src/lib/motion/timings.ts`, and a script copies them into `tokens.css`. This file is the *how*: the
principles those tokens serve. Warm near-black surfaces, one accent — the soft steel
`--accent-bright` — that means "needs the human", a shared sans type scale. Restraint
over decoration. How those choices show up in the product is `docs/design.md`.

**Two themes.** Dark is the default look; the one light theme is near-white paper, close to
Claude's light mode with a little of its warmth (owner, 22 Dec), with no variants. `tokens.css` gives every colour token its dark value in
`:root` and its light value under `:root[data-theme="light"]`; a token that reads the same on both
grounds (the bright set, chart series, media overlays) is written once. Lifts, tracks and hairlines
over a surface use `rgb(var(--lift-rgb) / n%)`: white on dark, warm ink on paper.

On paper, **nearer is lighter**. The ground (the gutter) is the darkest, the page stands on it, and a card
stands on the page. A well goes back down. Each lower level is also a little warmer. The levels are the
`--paper-*` tokens at the top of the light block, each written once, and every light surface takes one of
them. Every card wears one thin edge, `--page-card-lift`, which is `none` in dark. A card inside a card has
no edge of its own.

On paper the colour steps turn round: deep is the palest, and light is darker than the fill. Each step
except the fill has one lightness for every colour, so no Manager is louder than another. The fill is shared by both themes.
Pages take a step through `colourStep`, which reads the light step first. The Felt 2 avatars always use
the dark steps and fixed ink, so a character looks the same on either ground.

Distilled from `tokens.css`, `PRINCIPLES.md`, and the Vylo conversation reference (no-divider fades,
recessed composer).

## Surface roles

- `--surface-1` is the main neutral plane; `--surface-2` is the contained neutral
  plane for cards, controls, and the human message bubble. In dark a page card has no edge: its
  fill alone separates it. In light it is lighter than the page and wears `--page-card-lift`. The workspace rail's column takes the page's colour with no line
  between them, and `--surface-rail` fills its bubbles, one close step from the page.
  `--surface-raised` is the plane of the command menu, the shortcut sheet and the phone layout's
  menus, with a 1px `--border-raised` ring. The composer field is `--surface-input` with a 1px
  `--border-input` edge one step lighter.
- `--surface-recessed` is for wells, editors, code, and persistent selections.
- **The popover** is one container on desktop, for every menu, picker, preview and pop-up: the
  sidebar's own fill, a 12px corner and one shadow, whose first layer is the edge. What stands
  lower inside it, such as the recap in a preview or a field, takes `--popover-well`. It fades in
  as it moves 4px away from its button, and it fades out faster in its place. Its rows are 32px keys:
  one row is raised at a time, by the pointer or by the arrow keys, and the chosen row is held
  down. A popover carries `popover-panel`, and the "Popovers" section of `assets/app.css` does the
  rest from the `--popover-*` tokens. The phone layout keeps its own menus.
- **The tooltip** is the same thing in small, with the shortcut in a recessed box. One tooltip
  serves every control that has a `title`, so the browser's own box never shows.
- `--surface-chip` is a small quiet fill that stands on a card: a pill, a chip, an attachment.
- `--surface-ink` is the cool near-black conversation band and human-input panel;
  it also supplies dark foreground ink on bright fills.
- **The key** is the one desktop hover. A thing that gets a fill under the pointer rises 1px like a
  key, on its own box and with its own corner, with a soft shadow. A press pushes it in. A selected
  thing, or one with its menu open, is held down: flat, quieter, and still. The gray is one small
  step on the surface below, so it looks the same on a page, in a card and in the sidebar. The last
  section of `assets/app.css` lists what rises, and the `--key-*` tokens hold the values. A component
  does not paint its own desktop hover. Toggles, switches, tables, links in text and images keep
  their own. If only the words of a thing change, it does not rise.
- `--interaction-hover` is a translucent image over the element's own surface. The phone layout
  and the keyboard's mark in a list use it.
- A row that opens and closes content below it carries `disclosure-row`, and it is a key, open or
  closed. Keyboard focus keeps its outline. At rest it looks the same open or closed: nothing
  lights a row because it is open.
  The stage that holds a proposal splits its header into two keys, the stage and
  "Approver User", 8px apart like the Manager cards. The stage key is a disclosure row. The
  approver key lights cobalt, from the bright set, and stays cobalt while its list is open.
- `--scrim` dims the background behind an open layer. It is not the inverse of
  hover and does not share hover's strength.
- `--shadow-float` is the common shadow for floating notices and the phone layout's menus.

## Principles

1. **Omit, then omit again.** Every element is guilty until proven load-bearing. Cut labels,
   chrome, and "helpful" text. The owner built this — don't explain it back to him ("remembers
   the thread", session ids, hint bars: gone).

   Do not join two texts with a middle dot. Write them as one phrase ("Opus 5.6 Medium"), use a
   comma or a sentence, or separate different kinds of text with space and tone.
2. **Content only.** Strip per-item decoration. No avatars, name labels, timestamps, counts, or
   action buttons unless they do real work. A conversation turn *is* its text; a ticket field *is* its
   value.

3. **Fade, don't divide.** Prefer no lines. Let scroll areas dissolve into solid bars (a mask
   gradient), and get depth from a recessed surface (`--surface-recessed` + an inset shadow) or a
   raise, not borders. Spend a `--border-color` hairline only where a real seam is needed.

4. **One accent, one meaning.** `--accent-bright` means *needs the human* — a pending
   approval, a required action. Never decorative. If the accent is everywhere it says nothing; that
   is why it stays out of ordinary agent prose and shows up on the gate and on the enabled Send control.
   The deep colours of "Character in the frame" live in the frame, short moments and a few controls under the pointer.
   Charts use their own series palette. One exception: in a sidebar card, the marks that need you (the dot,
   your Review icon, Paired) take the card's colour in place of the accent. There the mark's shape says
   "needs you", and every spinner in the card stays grey.


5. **Asymmetry carries meaning.** Different things look different. The human's message is a
   contained pill; the agent's is bare prose. The gate is the accent; settled state is quiet. Don't
   make everything a rounded card with a shadow.

6. **Scannable and self-evident.** Design billboards, not brochures — visual weight equals
   importance. Use conventions (chevrons, a search glyph, top-left identity) over cleverness. If
   it needs an instruction to use, redesign it, don't caption it.

7. **Feedback for anything that waits.** A real gateway round trip is ~10s. Show it: dots that
   hand off to smooth streaming, a working marker on a running ticket. Never leave a surface
   frozen and silent. Every spinner turns in step: one turn (`--motion-loop-spin`), started on the
   page's clock, so all spinners point the same way at every moment.

8. **Use the shared scales.** Text uses six roles and five tones (the "Direction v2 roles"
   block in `tokens.css`): page title 26/600, section head 15/600, body 14/400 at 1.55,
   rail title 16/600, row 13.5/400 (500 when it needs the person), and Small 12.5/450 for
   eyebrows, group headings, meta, dates, counts, axes and table heads. Tones are strong
   (92%), primary (84%, body and recaps), secondary (62%, dimmed rows, secondary button
   labels), tertiary (45%, Small text) and faint (32%, disabled). Faint words
   that must still be read, such as a placeholder, use `--tone-faint-words`, which is darker on paper. The older
   `--text-*` and `--type-*` names land on these, so no screen can reach a seventh size.
   Hierarchy comes from tone, not from more sizes and weights. Nothing marks a
   selected or current state with a left-edge line: selection is a fill. Every page has one
   line above its title (where it lives, then its own facts) and only its recap below; the
   rail keeps one left edge, with the Manager's name, not an indent, carrying its structure.
   There is one button (`Button.svelte`, `.button`, and a plain `button` in the HTML of an agent): 30px tall, radius 8, padding 0 12,
   label 13.5/450; primary is inverse, secondary a 13% fill, ghost no fill; a hover adds
   one 6% step. There is one segmented control (`SegmentedControl.svelte`, `.segmented`)
   with a 12% selected segment, and one focus ring: 1.5px accent, 2px off the control.
   Surfaces use the 12px radius. The radius and spacing scales stay fixed; new sizes need
   an explicit design decision.

9. **One sans voice.** Content and controls use the same sans stack (`--font-ui`):
   the system face on a Mac, and the self-hosted Inter (`assets/fonts/`) everywhere
   else. Hierarchy comes from size, weight, spacing, and emphasis. Code, diffs, tool output,
   and `code`, `pre`, `kbd`, and `samp` retain monospace because alignment carries meaning. Italics are for
   input placeholders and the quiet line on a Manager page. One numeral stands outside the sans
   voice: Review's count of cards left, in heavy condensed Archivo, which is decoration, not text.

10. **Depth is rationed to the ask.** The one raised approval surface earns a top highlight
    and a long soft shadow, with the accent Approve glowing beneath.
    Nothing else on any page is elevated. Hairlines survive only where a real list needs a seam
    (the ticket stage spine, manager rows) and at the conversation rail edge; blocks are
    otherwise separated by space, not lines.

## Character in the frame

Working surfaces stay quiet: cards, rows, type and the conversation are as above. The owner's
character lives in the frame (the seams, the dark ground between the panels) and in short moments.

- **Deep colours, never dusty.** Every character colour is a token in `tokens.css`, deep and
  intense, with the richness of the gutter blue and crimson.
- **Colour steps.** Every colour has five steps, darkest first. Each step has one depth, but Bubblegum, Lime and Lavender are brighter: **deep** (the gutter),
  **rest** (a small mark at rest), **lit** (a mark pointed at, open or unread),
  **fill** (the swatch; a sidebar mark that needs you) and **light** (the felt highlights; that
  sidebar mark on a row or header pointed at or open). Each step has a token, `--colour-<name>-<step>`.
  The blue and crimson gutters retain their original hex values. Other steps use OKLCH for Display P3 screens.
  A fade within one colour moves along its steps. A change between colours uses the crossfade below.
- **The bright set.** Buttons, icons and moments keep one bright colour each, outside the steps:
  the bottom card's tiles, the Focus switch, links, Review's final squares and the controls
  below.
- **Each Manager owns a colour.** Its avatar, page, Tickets and Review cards share that colour.
  The same rule applies to the Chief, even on a Ticket with a Project. Review takes the Chief’s colour on its base and final pages.
  In dark mode, the gutter and Review count use lower chroma for Pink, Viridian, Cobalt and Purple. StageSeams handles each change, including the preview in the avatar editor.
- **The editor starts with Colour.** The Chief and every Manager choose from the same 14 colours, in two rows of seven above Character and Eyes.
  Steel is the Chief's default. The check mark is dark on Bubblegum, Lime and Lavender. A pointer or keyboard focus previews a swatch throughout the frame.
  Done saves the avatar and colour together. Cancel, Escape or an outside press restores both.
  Shuffle keeps the colour. Reset restores all defaults.
- **A Manager's character can be black and white.** The checkbox under the portrait changes only the character: charcoal felt, white accents and neutral eyes. The Manager colour stays on the page, the sidebar card with its scene and crew, and Review. The final Review portrait keeps the choice of the Manager it draws. The Boss, the User and package art have no such choice.
- **Charts use the shared series palette.** For a split by project, each stack segment, line or grouped bar takes the next series colour.
  A press names the parts. These charts have no legend.
- **One solid colour.** The seams show one step of one colour. A layer on top replaces the colour
  beneath it, so the frame never shows a muddy third colour. Hovering a sidebar card leaves the
  seams as they are.
- **Heads match, not outlines.** All heads have about one width at the height of the eyes, one middle line and one eye line, and all shoulders end on one ground. Hats, ears, wings and rays do not count, and they can reach as far as they want.
  The mushroom's eyes stand lower, because its face is under the cap. `FIT` in `lib/avatars/felt.ts` holds the size and place of each character for every screen. A new character needs its own line there, matched by eye beside the others. Stickers keep their own sizes.
- **The avatar carries the colour into the sidebar.** Each Manager's name, and the Chief's, starts
  with its Felt 2 avatar, dyed in its colour: 38 px in Focus and All, 40 px in the hover card and the page
  title, 32 px in the settled list, 20 px in a page's top line. It rests a little dim and lights
  with its name. The sidebar avatar uses Rest or Lit in its shadows and keeps its felt highlights. Its gaze follows the pointer across the whole card, even when the list scrolls. Each header and Ticket keeps its own highlight and preview.
  Managers only uses the large illustrated card for every Manager and Chief. The same portrait and name move as the card changes size.
  On these cards a crew stands on the ground of the scene, below the name: small gray copies of the portrait, one for each Ticket at work, 20 at most. Over 720 px the crew is one row on the bottom edge of the card, closer together when it is large.
  It is background. It takes the Manager's color only when the card is pointed at, focused or selected.
  A letter at the portrait is an unread message. Three quiet dots are the Manager's own work. The letter takes priority. Over 720 px both stand behind the character's shoulder, turned 14 degrees. They do not cover the face or the name.
  At rest, one figure in the whole sidebar nods every six seconds, together with the dots. Nothing moves with reduced motion.
  The iPhone cards show the same crew in full color by default, in dark and light, and keep the speech bubble with two lines for a message or three dots for work.
  The iPhone keeps the scene colors at all times.
  In Focus and All the avatar box starts 12 px inside the card. The name is 16/20 and wraps at a 60 px inset. A single line gives a 48 px header. Two lines add 6 px above and below the text. A Ticket list adds a 2 px gap, 4 px on each side and 6 px below. Its rows start 12 px in. Cards stand 6 px apart.
  In Managers only a card is at least 80 px high. Its avatar is 86 px on a header over 290 px and 75 px up to 290 px. The name is 16/19 in the middle of the height, on the whole scene, with no fade around it. A long name makes the card taller, and a crew keeps 14 px free below the name. On the narrowest sidebar, or with a very long word, the name stands below a 60 px avatar.
  Each scene is drawn one time, 520 px wide, and the card shows its right end. Place the moon, the clouds and the birds from the right end, because the card cuts the left part.
  The phone layout always shows the large cards in their colour: a 96 px card with a 104 or 88 px avatar (72 px above a name), a 4 px gap and foot, and cards 8 px apart.
- **Each device chooses how strong the colour is.** Settings → Appearance → Colour offers Full, Calm (the default) and Still. It applies on screens over 720 px. The phone layout and the iPhone app do not have it.
  The frame shows 100% of its colour in Full, 70% in dark and 45% in light in Calm, and none in Still. Still thus shows no fade, pulse or colour preview in the frame.
  The background of a big card that is pointed at or selected takes 80% of the scene colour in Full and 45% in Calm and Still. Its picture is a little less saturated. Marks and the Review count keep their full colour.
  The characters and crews also tone down (`lib/avatars/tone.ts`): slightly in Full, and one step more in Calm and Still. Each keeps all its own colours, and a loud colour comes down the most. Black and white wins over the tone. The phone layout and the website show the felt as it is drawn.
- **The User is the plainest member of the staff family.** One still drawing (`lib/avatars/user.ts`): Pale oat
  in dark mode, warm gray in light mode. It has no colour family, and the Manager editor does not offer it. It shows only
  where someone can change or choose a Reviewer: 20 px on the Reviewer key of an unfinished stage, in its list and in the
  choices of Approve, and 24 px in Move review. The role always stands beside the face, for the User as for a Manager and
  The Boss. Everywhere else the User is text, also as the Reviewer of a completed stage.
- **The seams have one owner.** `StageSeams.svelte` alone decides how they move. Callers give
  intents only: the place's colour, and what Review shows (a card, the final page, or nothing).
  No caller passes a timing, a fade or a pulse.
- **Every change crossfades.** A new colour or step is drawn underneath and the old one fades
  off the top on the colour timing, never darker or brighter on the way. The first paint and
  reduced motion show at once.
- **One pulse.** The seams and count in Review share a pulse with the Focus switch. Each
  comes in over `--pulse-in` (160ms), holds `--pulse-hold` (80ms) and goes over `--pulse-out`
  (600ms). Nothing writes its own timing.
- **Reward on action.** In Review a card that lands after another card, after Approve or Skip,
  pulses the seams in its Manager’s or the Chief’s colour, from its deep step up to its rest step. The first card
  after the base page, or one reached from another page, only crossfades. The striped count of cards left
  follows the gutter color and its pulse behind the cards, controls and text.
  The final page crossfades to the Chief’s Lit step while new cards wait and Deep when nothing is new.
  On each visit, Review picks one of five positions at random. Each position keeps its color and size.
  Review independently picks a random active Manager’s portrait, or the Chief’s if none are active.
  The portrait fills 80% of the square before the panel clips it. Its eyes and head follow the pointer across the page.
  The square moves or shrinks to clear the headline, buttons and composer. It disappears if less than 80 px fits.
- **Small touches.** The bottom card's places show a deep tile on hover, one colour each, and keep it, pushed in, while open; the
  Focus switch rests gray, takes color on hover and pulses on each change. The conversation switch does the same. Links in text are rose at rest and show a cobalt block with
  white words on hover. One rule in `assets/app.css` owns them: a link with no class of its own
  and a Markdown link. A button that reads as a link takes `text-link`. Do not give a link a class
  or a colour for its look. The sealed frame of a
  designed card has its own copy.
- **Controls under the pointer.** A few controls keep their look at rest. On hover they rise like
  the other keys and take a deep fill with white ink: a ready Send cobalt, Stop pink, the dock's Open and Close pink, the sidebar
  button violet, and Approve, Send it back, Mark read and the Reviewer key cobalt. With its panel open, Approve or the Reviewer key is held down like any other menu key. A dim Send stays grey.
- **Reduced motion** keeps the colours and drops every animation.

## Motion

Every move in the app takes one of three timings, owned by `web/src/lib/motion`. A timing is a
fixed duration on one plain curve, CSS's `ease-out` (`cubic-bezier(0, 0, 0.58, 1)`): the move
starts at speed and slows to a stop on its target.

| Timing | Duration | For |
|---|---|---|
| state | 150 ms | a small change in place: a menu, a count, a row that fades out |
| move | 250 ms | anything that moves or changes size: the sidebar and its cards, rows, sheets, the composer, Review |
| colour | 350 ms | colour over a large area: the gutter |

- **One owner.** A caller says where a thing goes and names a timing. It never writes a duration
  or a curve. CSS moves (hover, colour) use the `--timing-*` tokens made from the
  same timings. A web test refuses a timing written anywhere else.
- **Nothing bounces.** No move overshoots its target or creeps in at the end. The sidebar, its
  cards and their rows share one timing, so a row keeps its place in its card as both move.
- **A move can change its mind.** A new target starts a fresh move from where the thing is, so a
  move stopped or turned halfway never jumps. It does not keep its old speed, so it never swings
  past the new target.
- **Nothing just appears.** Sheets, menus and dialogs arrive and leave on a timing. Moves use
  transform and opacity where they can, so they run on the compositor at the display's rate.
- **A swiped page follows the fingers.** In the Mac app, two fingers move the page itself, and the page
  beneath moves by 30% of the width under a shade (`--page-swipe-*`). After the lift it ends on the move
  timing, from where it is. Every way back uses this one slide. A page without a copy slides in empty.
- **Review's cards turn like pages.** The next card covers the last one with the same depth, on the move
  timing from the press. The actions on the top line keep still.
- **Loading never moves what is shown.** A placeholder takes the size of what is coming when that
  size is known, such as one row for each row on its way. Inside a fold it takes no size, so the
  fold only grows. What stands under a card that cannot know its size yet waits unseen.
- **A long list has its true length from the start.** Grey rows hold the place of the rows that are
  on their way, so the scrollbar is right and the row being read stays where it is. If the rows
  cannot load, their place says so and offers Try again.
- **A page comes at the click.** It draws its line, title and composer at once from what the
  sidebar holds. Its body comes in one piece when its reads are in, with a short fade if they
  came after the page drew. A wait under a second shows no placeholder. A placeholder that does
  show stays at least 400 ms, so it never flashes.
- **A file on its way shows one ring.** A picture, a video, a sound, a page or a document has a
  shape that nobody knows yet, so it has no skeleton. After the same second, a small ring turns in
  the middle of its place, or around the play button (`FileWait.svelte`). The file replaces it as
  soon as it can be read, and the ring never holds it back. If the file fails, or gives no answer in
  30 seconds, the same place says so and offers Try again.
- **The pulse is not a move.** Review's pulse keeps its own beat (`--pulse-*`). Loops, such as a
  spinner, keep theirs (`--motion-loop-*`).
- **Reduced motion** puts every move at its end at once. Review keeps its short fade.

## Applied so far

- **The conversation** (`web/src/components/conversation/`, `web/src/lib/conversation/`,
  `assets/app.css`) — Web Focus pairs quiet gray owner bubbles on the right with replies
  on the left (`web/src/components/conversation/focus.css`). Team and Full keep plain
  agent prose. All three share permissions and a recessed composer with the model and effort
  in force plus Steer, Send Now, run-when-free, Stop and New when applicable.
- **Shared typography across every screen** (`assets/tokens.css` type scale;
  `web/src/routes/*` + the `[data-screen="…"]` blocks in `assets/app.css`) — one
  system sans voice for content and controls, with monospace for aligned technical
  text. Size, spacing, and emphasis carry the hierarchy.

## Framing

The per-ticket agent is an **employee** taking on the task (not a "mind"). Its **ceiling** — the last
thing it may do on its own before it proposes and waits — is the grant, and its **holder** is who that
proposal is addressed to. Use employee / ceiling / holder language in copy.
