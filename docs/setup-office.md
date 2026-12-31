# The setup office

Every setup step stands in one picture: the office with The Boss. `Office` draws the picture, Back and the motion. `OfficeStep` gives each step the same place for its words and buttons. Both are in `web/src/components/office/`, and the pictures are in `assets/setup-office/`.

```svelte
<Office lightDown={installing}>
  {#if step === "agents"}
    <OfficeStep name="agents" title="Choose your agents." lead="You need one." wide onback={() => step = "place"}>
      …the content…
      {#snippet buttons()}
        <Button variant="primary" onclick={next}>Continue</Button>
      {/snippet}
    </OfficeStep>
  {:else if step === "model"}
    <ModelStep />   <!-- a component that shows an OfficeStep -->
  {/if}
</Office>
```

## A step

- Show one `OfficeStep` at a time, each in its own `{#if}` branch. A new branch makes the old step leave and the next one arrive. A step whose words change in place does not move.
- `buttons` is always in view. Only the content above it scrolls, and it fades while there is more. The primary button is the main one, and Enter presses it. Use one primary button in a step.
- The title takes the focus when the step arrives.
- `onback` shows Back, and moves the steps the other way. Leave it out while the step cannot go back. If another button also goes back, wrap its change in `goBack` from `stepBack.ts`.
- `wide` is for cards and lists. They then stand partly over the glass in a small window.
- `after` stands under the buttons, for a line that waits and the help for it.
- `OfficeCards` shows cards side by side, one for each answer. A press on a card is the answer.
- `OfficeLine` is one line of work: waits, runs, done or stopped. `office-link` is the quiet underlined button, and `office-problem` is an error.
- Text on the wall uses the usual `--tone-*` tokens, which the office sets for its wall. A card uses `--surface-1`, with `--office-card-secondary` for its small text.

## The office

- `lightDown` puts the light down, as during an install.
- `chair` draws the live Boss at the size that it gets. He takes the chair when `picked` is true. Until then the drawn Boss sits there. The setup page cannot reach a home, so it has no live Boss.
- `status` is the quiet line next to Back.
- `fadesIn` is for an office that opens over the app. A page that starts with the office leaves it out.
- `page` gives the app's page. When the office goes, its picture shrinks to that page and fades. Without it, the office fades.

## Two pages, one office

Setup is at `regularstaff://setup` and the app is at `regularstaff://app`, so a new page loads between them. The Mac app keeps a picture of the office over the window until the new page shows (`desktop/src/held_picture.ts`). The picture also goes when the new page fails, and after five seconds at most.

A page counts as shown when its office is drawn, or when the app is ready. If the app will open an office by itself after its start, set `data-office-opens` on the `html` element before it is ready, and remove it if no office opens. The first step of the new office stands in its place with no motion.
