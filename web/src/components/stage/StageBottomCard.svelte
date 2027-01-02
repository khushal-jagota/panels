<script lang="ts">
  import DestinationIcon from "../DestinationIcon.svelte";
  import SettingsSectionList from "../settings/SettingsSectionList.svelte";
  import type { SettingsSection } from "../../lib/settings/address";
  import { tick, untrack } from "svelte";
  import { lastPlace, PageList, rememberPlaceInNotebook } from "../../lib/notebook";
  import { entryKey } from "../../lib/pageMove/steps";
  import { opensInPlace } from "../../lib/workspaceRailInteraction";
  import { visit } from "../../lib/pageMove/visit";
  import type { StageDrawer } from "../../lib/stage/frame.svelte";
  import { chooseInSidebar, phonePlace } from "../../lib/pageMove/travel.svelte";
  import { registerEscapeCloser } from "../../lib/keyboard/layer.svelte";
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";

  const destinations = [
    ["calendar", "Calendar"], ["docs", "Docs and files"], ["mail", "Mail"]
  ] as const;
  type Destination = typeof destinations[number][0];
  let more: HTMLButtonElement;
  let { place, reviewCount, onReview, selectReview, settingsSection, pages = {}, drawer = $bindable(null) }: {
    place: string;
    reviewCount: number;
    onReview: boolean;
    selectReview: (event: MouseEvent) => void;
    settingsSection: SettingsSection | null;
    pages?: Partial<Record<Destination, string>>;
    drawer?: StageDrawer | null;
  } = $props();

  const isIn = (href: string | undefined): boolean => href !== undefined && (place === href || place.startsWith(`${href}/`));
  /** Where the list of pages stood open, by the entry of the window's history. Back brings it up again. */
  const withPages = new Map<string | undefined, boolean>();
  let started = false;
  $effect(() => {
    void place;
    drawer = untrack(restingDrawer);
    started = true;
  });
  $effect(() => {
    if (!isIn(pages.docs)) return;
    rememberPlaceInNotebook(place);
    withPages.set(entryKey(), drawer === "docs");
  });
  /** The wide layout keeps the Settings list open while a Settings page is. A phone has a page for it.
   *  The list of pages stays from page to page. A link from elsewhere does not bring it up. */
  function restingDrawer(): StageDrawer | null {
    if (isIn(pages.docs)) return drawer === "docs" || (withPages.get(entryKey()) ?? !started) ? "docs" : null;
    return settingsSection !== null && !phonePlace.on ? "settings" : null;
  }
  function docsPressed(event: MouseEvent): void {
    if (!opensInPlace(event)) return;
    event.preventDefault();
    drawer = drawer === "docs" ? null : "docs";
    // On a phone the person first chooses a page, because the sidebar covers it.
    if (!phonePlace.on && !isIn(pages.docs)) visit(lastPlace());
  }

  let shown = $state<StageDrawer | null>(null);
  $effect(() => { if (drawer) shown = drawer; });
  let content = $state<HTMLElement | null>(null);
  let contentHeight = $state(0);
  $effect(() => {
    if (!content) return;
    const observed = content;
    const measure = () => { contentHeight = observed.offsetHeight; };
    const sizes = new ResizeObserver(measure);
    sizes.observe(observed);
    measure();
    return () => sizes.disconnect();
  });

  $effect(() => registerEscapeCloser(() => {
    // The list of pages stays. Escape is Back there.
    if (drawer !== "settings") return false;
    if (content?.contains(document.activeElement)) more.focus();
    drawer = null;
    return true;
  }));

  let review = $state<HTMLElement | null>(null);
  let reviewNumber = $state<HTMLElement | null>(null);
  let reviewWords = $state<HTMLElement | null>(null);
  let numberWidth = $state(0);
  let wordsFit = $state(false);
  let compact = $state(false);
  const WORDS_GAP = 6, ICON_GAP = 8;
  $effect(() => {
    if (!review || !reviewWords) return;
    const card = review, number = reviewNumber, words = reviewWords;
    const measure = () => {
      // The expanded card has 14px on the left and 13px on the right.
      const room = card.clientWidth - 27;
      numberWidth = number?.offsetWidth ?? 0;
      compact = card.clientWidth < 96 || room < numberWidth + 26;
      const icon = card.querySelector(".stage-review-icon")?.getBoundingClientRect().width ?? 0;
      wordsFit = (number ? numberWidth + WORDS_GAP : 0) + words.scrollWidth + ICON_GAP + icon <= room;
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(card);
    if (number) sizes.observe(number);
    measure();
    return () => sizes.disconnect();
  });

  async function settingsPressed(event: MouseEvent): Promise<void> {
    if (phonePlace.on) {
      chooseInSidebar("#/settings");
    } else {
      drawer = drawer === "settings" ? null : "settings";
      if (drawer && event.detail === 0) {
        await tick();
        content?.querySelector<HTMLElement>("a")?.focus();
      }
    }
  }
</script>

<div class="stage-bottom-card" data-stage-bottom-card data-stage-drawer={drawer ?? undefined}>
  <div class="stage-drawer" style:height={drawer ? `${contentHeight}px` : "0px"} inert={!drawer} aria-hidden={!drawer} data-stage-drawer-box
    ontransitionend={(event) => { if (event.propertyName === "height" && !drawer) shown = null; }}>
    <div class="stage-drawer-content" bind:this={content}><div class="stage-drawer-card stage-card">
      {#if shown === "docs"}<PageList {place} />
      {:else if shown}
        <div class="stage-drawer-scroll"><SettingsSectionList section={settingsSection} /></div>
      {/if}
    </div></div>
  </div>
  <div class="stage-bottom-row" data-stage-bottom-row>
    <a href="#/review" class="stage-review stage-card" data-screen="review" onclick={selectReview} aria-current={onReview ? "page" : undefined}
      style:--number-width={`${numberWidth}px`} title="Review" aria-label={reviewCount ? `Review, ${reviewCount} waiting` : "Review, all clear"} class:stage-review--together={!wordsFit && (compact || !reviewCount)} bind:this={review} {...shortcutAttributes("review", "Review")}>
      <span class="stage-review-space stage-review-space--lead"></span>
      {#if reviewCount > 0}
        <span class="stage-review-count" data-review-badge bind:this={reviewNumber}>{reviewCount}</span>
        <span class="stage-review-words" class:stage-review-words--gone={!wordsFit} bind:this={reviewWords}>to review</span>
      {:else}
        <span class="stage-review-words stage-review-clear" class:stage-review-words--gone={!wordsFit} bind:this={reviewWords}>All clear</span>
      {/if}
      <span class="stage-review-space stage-review-space--mid"></span>
      <!-- A new element when the count comes or goes, so its colour changes at once, as the number does. -->
      {#key reviewCount > 0}<span class="stage-review-icon"><DestinationIcon name="review" /></span>{/key}
      <span class="stage-review-space stage-review-space--tail"></span>
    </a>
    <div class="stage-places stage-card">
      {#each destinations as [key, label] (key)}
        {@const href = pages[key]}
        {#if href}
          <a class="stage-place" {href} aria-label={label} title={label} data-stage-place={key} aria-current={isIn(href) ? "page" : undefined}
            {...key === "docs" ? { onclick: docsPressed, "aria-expanded": drawer === "docs" } : {}}>
            {@render icon(key)}
          </a>
        {/if}
      {/each}
      <button type="button" class="stage-place" bind:this={more} aria-label="More" title="More" {...shortcutAttributes("settings")} aria-expanded={drawer === "settings"} data-stage-place="settings"
        onclick={settingsPressed}>{@render icon("more")}</button>
    </div>
  </div>
</div>

{#snippet icon(key: Destination | "more")}
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if key === "calendar"}<rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 10h16M8.25 3.75v3.5M15.75 3.75v3.5"/>
    {:else if key === "docs"}<path d="M7.25 4h6.5L18.5 8.75v9.5A1.75 1.75 0 0 1 16.75 20h-9.5a1.75 1.75 0 0 1-1.75-1.75V5.75A1.75 1.75 0 0 1 7.25 4z"/><path d="M13.5 4.25V9h4.75M9 13h6M9 16.25h4"/>
    {:else if key === "mail"}<rect x="3.75" y="5.75" width="16.5" height="12.5" rx="2"/><path d="M4.5 7.5l7.5 5.75 7.5-5.75"/>
    {:else if key === "more"}<path d="M6.5 12h.01M12 12h.01M17.5 12h.01" stroke-width="2.4"/>
    {/if}
  </svg>
{/snippet}

<style>
  .stage-bottom-card { --stage-row-height:44px; position:relative; z-index:4; flex:none; margin:0 var(--stage-gap) var(--stage-gap);
    /* What the sidebar (BoardRoute, a size container) leaves an open drawer: its height, less this
       row and the gaps at each end, and less the update card. In a short window the drawer keeps
       240px of that and covers the update card's foot, so its content stays readable. */
    --stage-drawer-most:calc(100cqh - var(--stage-row-height) - 2 * var(--stage-gap));
    --stage-drawer-room:max(min(240px, var(--stage-drawer-most)), var(--stage-drawer-most) - var(--rail-status-height, 0px)); }
  .stage-card { position:relative; isolation:isolate; border-radius:var(--stage-radius); background-color:var(--surface-rail); }
  .stage-card > * { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  /* The drawer opens upward from the row: its box takes its card's height and the gap under it,
     and the row stays where it is. Both stop at the room the sidebar has, so the row never leaves
     the window. The box stops there too, because its own height eases after a window that shrinks. */
  .stage-drawer { height:0; max-height:var(--stage-drawer-room); overflow:hidden; transition:height var(--timing-move-duration) var(--timing-ease); }
  .stage-drawer-content { display:flex; flex-direction:column; box-sizing:border-box; max-height:var(--stage-drawer-room); padding-bottom:var(--stage-gap); }
  .stage-drawer-card { display:flex; flex-direction:column; min-height:0; padding:6px 6px var(--space-1); }
  /* The part of a card that scrolls, under its head. Its ends fade as the list's do (BoardRoute).
     It reaches 4px past its rows at each side, so it does not cut their focus rings. */
  .stage-drawer :global(.stage-drawer-scroll) { min-height:0; margin-inline:calc(-1 * var(--space-1)); padding-inline:var(--space-1); overflow-x:hidden; overflow-y:auto; scrollbar-width:none; }
  .stage-drawer :global(.stage-drawer-scroll::-webkit-scrollbar) { display:none; }
  /* If the count and icons cannot share a line, keep both at their full size. */
  .stage-bottom-row { display:flex; flex-wrap:wrap; gap:var(--stage-gap); }
  .stage-bottom-row > * { height:var(--stage-row-height); }
  /* The spacers' flex-grow moves between 0.0001 and 1, never 0, so the change eases rather than
   * jumps. */
  .stage-review { flex:1; min-width:calc(var(--number-width) + 44px); display:flex; align-items:center; padding:0 13px 0 14px; color:var(--tone-secondary); font-size:var(--type-row); font-weight:500; text-decoration:none; white-space:nowrap; overflow:hidden;
    transition:color var(--motion-fast) var(--motion-ease); }
  .stage-review-space { flex:0.0001 1 0px; min-width:0; transition:flex-grow var(--timing-move-duration) var(--timing-ease); }
  .stage-review-space--mid { flex-grow:1; }
  .stage-review--together { padding:0 10px; }
  .stage-review--together .stage-review-icon { margin-left:6px; }
  .stage-review--together .stage-review-space--lead, .stage-review--together .stage-review-space--tail { flex-grow:1; }
  .stage-review--together .stage-review-space--mid { flex-grow:0.0001; }
  .stage-review-count { flex:none; font-size:var(--type-page-section); font-weight:var(--weight-title); letter-spacing:-0.01em; font-variant-numeric:tabular-nums; }
  .stage-review-words { flex:none; margin-left:6px; color:var(--tone-secondary); font-weight:var(--weight-small); }
  .stage-review-words--gone { position:absolute; visibility:hidden; }
  .stage-review-clear { margin-left:0; }
  .stage-review-icon { flex:none; display:block; width:18px; height:18px; margin-left:8px; color:var(--tone-tertiary);
    transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast), color var(--motion-fast) var(--motion-ease), margin var(--timing-move-duration) var(--timing-ease); }
  .stage-review-icon :global(svg) { display:block; width:18px; height:18px; }
  /* Something waits: the number and the icon take one colour, here and on the Review page. */
  .stage-review-count, .stage-review-count ~ .stage-review-icon { color:var(--review-pending); }
  .stage-review--together .stage-review-clear + .stage-review-space--mid + .stage-review-icon { margin-left:0; }
  .stage-review:is(:hover, :active, [data-key="down"], [aria-current="page"]) {
    background-color:var(--place-tile-review);
    & :is(.stage-review-count, .stage-review-words) { color:var(--place-tile-review-ink); }
    & .stage-review-icon { color:var(--place-tile-review-glyph); }
  }
  .stage-review[aria-current="page"]:active { translate:0 calc(2 * var(--key-sink)); }
  .stage-places { margin-left:auto; flex:none; display:flex; align-items:center; gap:2px; padding:6px; }
  .stage-place { position:relative; flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease), opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  .stage-place :global(svg) { width:18px; height:18px; }
  .stage-place[data-stage-place="calendar"] { --tile:#d8262c; --glyph:#fbf3e1; }
  .stage-place[data-stage-place="docs"] { --tile:var(--place-tile-usage); --glyph:var(--place-tile-usage-glyph); }
  .stage-place[data-stage-place="mail"] { --tile:#6b2fd6; --glyph:#ffd23f; }
  .stage-place[data-stage-place="settings"] { --tile:var(--place-tile-settings); --glyph:var(--place-tile-settings-glyph); }
  .stage-place:is(:hover, :active, [aria-current], [aria-expanded="true"]) { background:var(--tile); color:var(--glyph); }
  /* Open: the place keeps its colour and stays pushed in. */
  .stage-review:is(:active, [data-key="down"], [aria-current="page"]), .stage-place:is(:active, [aria-current], [aria-expanded="true"]) { box-shadow:var(--key-bright-press-shadow); translate:0 var(--key-sink); }
  :is(.stage-review, .stage-place):focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  @media (prefers-reduced-motion: reduce) { .stage-drawer, .stage-review, .stage-review-words, .stage-review-space, .stage-review-icon, .stage-place, .stage-card > * { transition:none; } }
  @media (max-width: 720px) {
    /* One Manager stays in view over an open drawer. */
    .stage-bottom-card { --stage-drawer-most:calc(100cqh - var(--stage-row-height) - 3 * var(--stage-gap) - 104px); margin-bottom:max(var(--stage-gap), env(safe-area-inset-bottom)); }
  }
</style>
