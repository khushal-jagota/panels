<script lang="ts">
  /** The sidebar's bottom bar: the places outside the list, as two cards side by side. The Review
   *  card is the link to Review and reads as the Review page's own sentence: how many wait, "to
   *  review", and its icon, or "All clear". Settled, Usage and Settings are icons in the card
   *  beside it. Each opens upward in one card above both, to the height of its own content, with
   *  one motion. When the sidebar has less room than that, the card takes the room and its content
   *  scrolls. One is open at a time, and the same icon closes it. The Settings section links
   *  open their pages. From a Settings page, closing the list returns to the previous page. */
  import type { Snippet } from "svelte";
  import DestinationIcon from "../DestinationIcon.svelte";
  import UsageCard from "../usage/UsageCard.svelte";
  import SettingsSectionList from "../settings/SettingsSectionList.svelte";
  import type { SettingsSection } from "../../lib/settings/address";
  import { returnPlace } from "../../lib/settings/returnPlace";
  import { stageSidebar, toggleStageSidebar, type StageDrawer } from "../../lib/stage/frame.svelte";
  import { chooseInSidebar, phonePlace } from "../../lib/phone/travel.svelte";
  import { registerEscapeCloser, registerShortcut } from "../../lib/keyboard/layer.svelte";
  import { isMacPlatform, shortcutAttributes } from "../../lib/keyboard/shortcuts";

  let { place, reviewCount, onReview, selectReview, settingsSection, settledCount, settled, drawer = $bindable(null) }: {
    place: string;
    reviewCount: number;
    onReview: boolean;
    selectReview: (event: MouseEvent) => void;
    settingsSection: SettingsSection | null;
    settledCount: number | null;
    settled: Snippet;
    drawer?: StageDrawer | null;
  } = $props();

  $effect(() => {
    void place;
    drawer = restingDrawer();
  });
  /** The wide layout keeps the Settings list open while a Settings page is. A phone has a page for it. */
  function restingDrawer(): StageDrawer | null {
    return settingsSection !== null && !phonePlace.on ? "settings" : null;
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

  function toggle(kind: "settled" | "usage"): void {
    drawer = drawer === kind ? restingDrawer() : kind;
  }

  // The page's address closes the card. With Usage already on screen the address stays the same,
  // so the press closes it. A press that opens a new tab or window leaves the card open.
  function fullUsagePressed(event: MouseEvent): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (settingsSection === "usage") drawer = restingDrawer();
  }

  $effect(() => {
    const stops = [
      registerShortcut({ id: "usage", run: () => {
        if (stageSidebar.hidden) toggleStageSidebar();
        toggle("usage");
      } }),
      registerEscapeCloser(() => {
        if (drawer !== "settled" && drawer !== "usage") return false;
        toggle(drawer);
        return true;
      }),
    ];
    return () => { for (const stop of stops) stop(); };
  });

  let review = $state<HTMLElement | null>(null);
  let reviewNumber = $state<HTMLElement | null>(null);
  let reviewWords = $state<HTMLElement | null>(null);
  let wordsWidth = $state(0);
  let wordsFit = $state(true);
  const WORDS_GAP = 6, ICON_GAP = 8;
  $effect(() => {
    if (!review || !reviewWords) return;
    const card = review, number = reviewNumber, words = reviewWords;
    const measure = () => {
      const style = getComputedStyle(card);
      const room = card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const icon = card.querySelector(".stage-review-icon")?.getBoundingClientRect().width ?? 0;
      wordsWidth = words.scrollWidth;
      wordsFit = (number ? number.offsetWidth + WORDS_GAP : 0) + wordsWidth + ICON_GAP + icon <= room;
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(card);
    if (number) sizes.observe(number);
    measure();
    return () => sizes.disconnect();
  });

  function settingsPressed(): void {
    if (phonePlace.on) {
      chooseInSidebar("#/settings");
    } else if (drawer !== "settings") {
      drawer = "settings";
    } else if (settingsSection !== null) {
      window.location.hash = returnPlace();
    } else {
      drawer = null;
    }
  }
</script>

<div class="stage-bottom-card" data-stage-bottom-card data-stage-drawer={drawer ?? undefined}>
  <div class="stage-drawer" style:height={drawer ? `${contentHeight}px` : "0px"} inert={!drawer} aria-hidden={!drawer} data-stage-drawer-box
    ontransitionend={(event) => { if (event.propertyName === "height" && !drawer) shown = null; }}>
    <div class="stage-drawer-content" bind:this={content}><div class="stage-drawer-card stage-card">
      {#if shown === "settled"}
        <div class="stage-drawer-head"><span>Settled</span>{#if settledCount !== null}<small data-settled-count>{settledCount}</small>{/if}</div>
        {@render settled()}
      {:else if shown === "usage"}
        <UsageCard onOpenFull={fullUsagePressed} />
      {:else if shown === "settings"}
        <div class="stage-drawer-scroll"><SettingsSectionList section={settingsSection} /></div>
      {/if}
    </div></div>
  </div>
  <div class="stage-bottom-row" data-stage-bottom-row>
    <a href="#/review" class="stage-review stage-card" data-screen="review" onclick={selectReview} aria-current={onReview ? "page" : undefined}
      class:stage-review--together={!wordsFit} bind:this={review} {...shortcutAttributes("review", "Review")}>
      <span class="stage-review-space stage-review-space--lead"></span>
      {#if reviewCount > 0}
        <span class="stage-review-count" data-review-badge bind:this={reviewNumber}>{reviewCount}</span>
        <span class="stage-review-words" class:stage-review-words--gone={!wordsFit} style:--words-width={`${wordsWidth}px`} bind:this={reviewWords}>to review</span>
      {:else}
        <span class="stage-review-words stage-review-clear" class:stage-review-words--gone={!wordsFit} style:--words-width={`${wordsWidth}px`} bind:this={reviewWords}>All clear</span>
      {/if}
      <span class="stage-review-space stage-review-space--mid"></span>
      <!-- A new element when the count comes or goes, so its colour changes at once, as the number does. -->
      {#key reviewCount > 0}<span class="stage-review-icon"><DestinationIcon name="review" /></span>{/key}
      <span class="stage-review-space stage-review-space--tail"></span>
    </a>
    <div class="stage-places stage-card">
      <button type="button" class="stage-place" aria-label="Settled" title="Settled" aria-expanded={drawer === "settled"} data-stage-place="settled"
        onclick={() => toggle("settled")}><DestinationIcon name="settled" /></button>
      <button type="button" class="stage-place" aria-label="Usage" {...shortcutAttributes("usage")} aria-expanded={drawer === "usage"} data-stage-place="usage"
        onclick={() => toggle("usage")}><DestinationIcon name="usage" /></button>
      <button type="button" class="stage-place" aria-label="Settings" {...(isMacPlatform() ? shortcutAttributes("settings") : { title: "Settings" })} aria-expanded={drawer === "settings"} data-stage-place="settings"
        onclick={settingsPressed}><DestinationIcon name="settings" /></button>
    </div>
  </div>
</div>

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
  .stage-drawer :global(.stage-drawer-head) { display:flex; align-items:center; justify-content:space-between; flex:none; height:30px; padding:0 9px; font-size:var(--type-small); font-weight:500; color:var(--tone-tertiary); }
  .stage-drawer :global(.stage-drawer-head small) { font-size:inherit; font-weight:var(--weight-small); font-variant-numeric:tabular-nums; }
  .stage-bottom-row { display:flex; gap:var(--stage-gap); height:var(--stage-row-height); }
  /* The spacers' flex-grow moves between 0.0001 and 1, never 0, so the change eases rather than
   * jumps. */
  .stage-review { flex:1; min-width:0; display:flex; align-items:center; padding:0 13px 0 14px; color:var(--tone-secondary); font-size:var(--type-row); font-weight:500; text-decoration:none; white-space:nowrap; overflow:hidden;
    transition:color var(--motion-fast) var(--motion-ease); }
  .stage-review-space { flex:0.0001 1 0px; min-width:0; transition:flex-grow var(--timing-move-duration) var(--timing-ease); }
  .stage-review-space--mid { flex-grow:1; }
  .stage-review--together .stage-review-space--lead, .stage-review--together .stage-review-space--tail { flex-grow:1; }
  .stage-review--together .stage-review-space--mid { flex-grow:0.0001; }
  .stage-review-count { flex:none; font-size:var(--type-page-section); font-weight:var(--weight-title); letter-spacing:-0.01em; font-variant-numeric:tabular-nums; }
  .stage-review-words { flex:none; display:inline-block; overflow:hidden; max-width:var(--words-width); margin-left:6px; color:var(--tone-secondary); font-weight:var(--weight-small); opacity:1;
    transition:max-width var(--timing-move-duration) var(--timing-ease), margin var(--timing-move-duration) var(--timing-ease), opacity var(--motion-base) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .stage-review-words--gone { max-width:0; margin-left:0; opacity:0; }
  .stage-review-clear { margin-left:0; }
  .stage-review-icon { flex:none; display:block; width:18px; height:18px; margin-left:8px; color:var(--tone-tertiary);
    transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast), color var(--motion-fast) var(--motion-ease), margin var(--timing-move-duration) var(--timing-ease); }
  .stage-review-icon :global(svg) { display:block; width:18px; height:18px; }
  /* Something waits: the number and the icon take one colour, here and on the Review page. */
  .stage-review-count, .stage-review-count ~ .stage-review-icon { color:var(--review-pending); }
  .stage-review--together .stage-review-clear + .stage-review-space--mid + .stage-review-icon { margin-left:0; }
  .stage-card > .stage-review-words { transition:max-width var(--timing-move-duration) var(--timing-ease), margin var(--timing-move-duration) var(--timing-ease), opacity var(--motion-base) var(--motion-ease) var(--motion-base), color var(--motion-fast) var(--motion-ease); }
  .stage-review[aria-current="page"], .stage-review[aria-current="page"] .stage-review-words { color:var(--tone-strong); }
  .stage-review[aria-current="page"] { --review-pending:var(--review-pending-open); }
  .stage-review[aria-current="page"] .stage-review-clear ~ .stage-review-icon { color:var(--tone-secondary); }
  .stage-places { flex:none; display:flex; align-items:center; gap:2px; padding:6px; }
  .stage-place { position:relative; flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease), opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  .stage-place :global(svg) { width:18px; height:18px; }
  .stage-place:hover { background:var(--wash-hover); color:var(--tone-strong); }
  .stage-place[data-stage-place="settled"]:is(:hover, [aria-expanded="true"]) { background:var(--place-tile-settled); color:var(--place-tile-settled-glyph); }
  .stage-place[data-stage-place="usage"]:is(:hover, [aria-expanded="true"]) { background:var(--place-tile-usage); color:var(--place-tile-usage-glyph); }
  .stage-place[data-stage-place="settings"]:is(:hover, [aria-expanded="true"]) { background:var(--place-tile-settings); color:var(--place-tile-settings-glyph); }
  /* Open: the place keeps its colour and stays pushed in. */
  .stage-place[aria-expanded="true"] { box-shadow:var(--key-bright-press-shadow); translate:0 var(--key-sink); }
  :is(.stage-review, .stage-place):focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  @media (prefers-reduced-motion: reduce) { .stage-drawer, .stage-review, .stage-review-words, .stage-review-space, .stage-review-icon, .stage-place, .stage-card > *, .stage-card > .stage-review-words { transition:none; } }
  @media (max-width: 265px) { .stage-review-count ~ .stage-review-icon { display:none; } }
  @media (max-width: 720px) {
    /* One Manager stays in view over an open drawer. */
    .stage-bottom-card { --stage-drawer-most:calc(100cqh - var(--stage-row-height) - 3 * var(--stage-gap) - 104px); margin-bottom:max(var(--stage-gap), env(safe-area-inset-bottom)); }
  }
</style>
