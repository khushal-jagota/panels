<script lang="ts">
  /** What the memory learns. One is always chosen, and Continue goes on. */
  let { onlyTaste, onchange, onenter }: { onlyTaste: boolean; onchange: (onlyTaste: boolean) => void; onenter: () => void } = $props();
  const HEART = "M14 22.5S5 17.3 5 11.2A4.7 4.7 0 0 1 14 9a4.7 4.7 0 0 1 9 2.2c0 6.100-9 11.300-9 11.300Z";
  const LIST = "M5.500 8.500l1.500 1.500 3-3.500M5.500 18.500l1.500 1.500 3-3.500M14.500 9H23M14.500 19H23";
</script>

<div class="cards" role="radiogroup" aria-label="What it learns">
  {#each [
    { taste: false, icons: [HEART, LIST], title: "Your taste and your work", line: "What you like, and how you want each job done." },
    { taste: true, icons: [HEART], title: "Only your taste", line: "What you like. It makes no lessons about jobs." },
  ] as const as card (card.taste)}
    <label>
      <input class="sr" type="radio" name="learns" checked={card.taste === onlyTaste} onchange={() => onchange(card.taste)} onkeydown={event => { if (event.key === "Enter") { event.preventDefault(); onenter(); } }} />
      <span class="icons" aria-hidden="true">{#each card.icons as icon}<svg viewBox="0 0 28 28"><path d={icon} /></svg>{/each}</span>
      <b>{card.title}</b><span class="line">{card.line}</span>
    </label>
  {/each}
</div>

<style>
  .cards { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
  label { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); min-height: 164px; padding: 18px; border: 0; border-radius: var(--radius-lg); background: var(--surface-1); color: var(--office-card-secondary); font: 13px/19px var(--font-ui); text-align: left; cursor: pointer; transition: background-color var(--motion-fast) var(--motion-ease); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { label:hover { background: linear-gradient(var(--wash-hover), var(--wash-hover)), var(--surface-1); } }
  label:has(:checked) { box-shadow: 0 0 0 2px var(--tone-strong); }
  label:has(:focus-visible) { outline: var(--focus-width) solid var(--focus-ring); outline-offset: 4px; }
  .sr { position: absolute; opacity: 0; pointer-events: none; }
  .icons { display: flex; gap: 6px; margin-bottom: auto; padding-bottom: var(--space-4); }
  svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  b { color: var(--tone-strong); font-size: 16px; font-weight: 600; line-height: 21px; text-wrap: balance; }
  .line { min-height: 38px; }
  @media (prefers-reduced-motion: reduce) { label { transition: none; } }
</style>
