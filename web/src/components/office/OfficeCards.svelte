<script lang="ts">
  /** Cards side by side, one for each answer. A press on a card is the answer. */
  export type OfficeCard = { value: string; pictures: ("mac" | "server")[]; title: string; line: string; off?: boolean };
  let { cards, picked = null, onpick }: { cards: OfficeCard[]; picked?: string | null; onpick: (value: string) => void } = $props();
</script>

<div class="cards">
  {#each cards as card (card.value)}
    <button type="button" class:off={card.off} aria-pressed={picked === card.value} disabled={card.off || picked !== null && picked !== card.value} onclick={() => { if (picked === null) onpick(card.value); }}>
      <span class="pictures" aria-hidden="true">
        {#each card.pictures as picture, index}
          {#if index}<i>+</i>{/if}
          <svg viewBox="0 0 28 28">{#if picture === "mac"}<rect x="5" y="6" width="18" height="12.5" rx="1.75" /><path d="M2.5 22h23" />{:else}<rect x="5" y="5" width="18" height="7.5" rx="1.75" /><rect x="5" y="15.5" width="18" height="7.5" rx="1.75" /><path d="M9 8.75h.01M9 19.25h.01" />{/if}</svg>
        {/each}
      </span>
      <b>{card.title}</b><span class="line">{card.line}</span>
    </button>
  {/each}
</div>

<style>
  .cards { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
  button { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); min-height: 148px; padding: 20px; border: 0; border-radius: var(--radius-lg); background: var(--surface-1); color: var(--office-card-secondary); font: 13px/19px var(--font-ui); text-align: left; cursor: pointer; transition: background-color var(--motion-fast) var(--motion-ease); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { button:not(.off):hover { background: linear-gradient(var(--wash-hover), var(--wash-hover)), var(--surface-1); } }
  button[aria-pressed="true"] { background: linear-gradient(var(--wash-selected), var(--wash-selected)), var(--surface-1); }
  .off { cursor: default; }
  .off .pictures, .off b { opacity: .45; }
  .pictures { display: flex; align-items: center; gap: 6px; margin-bottom: auto; padding-bottom: var(--space-4); }
  svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  i { font-style: normal; }
  b { color: var(--tone-strong); font-size: 16px; font-weight: 600; line-height: 22px; }
  .line { min-height: 38px; }
  @media (prefers-reduced-motion: reduce) { button { transition: none; } }
</style>
