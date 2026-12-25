<script lang="ts">
  /** The services that give a key for search by meaning. Voyage is recommended, and the others are one press away. */
  import { SEARCH_SERVICES, type SearchServiceId } from "../../lib/memory/memory";
  let { service, onchange }: { service: SearchServiceId; onchange: (service: SearchServiceId) => void } = $props();
</script>

<div class="services" role="radiogroup" aria-label="Service">
  {#each SEARCH_SERVICES as item (item.id)}
    <label><input class="sr" type="radio" name="service" value={item.id} checked={item.id === service} onchange={() => onchange(item.id)} />{item.name}{#if item.id === "voyage"}<small>Recommended</small>{/if}</label>
  {/each}
</div>

<style>
  .services { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: var(--space-3); }
  label { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px; border: 0; border-radius: var(--radius-md); background: var(--services-fill, var(--surface-1)); color: var(--services-ink, var(--tone-secondary)); font: 500 13px/20px var(--font-ui); cursor: pointer; }
  label:focus-within:has(:focus-visible) { outline: var(--focus-width) solid var(--focus-ring); outline-offset: 4px; }
  label:has(:checked) { box-shadow: 0 0 0 2px var(--tone-strong); color: var(--tone-strong); }
  .sr { position: absolute; opacity: 0; pointer-events: none; }
  small { color: var(--services-ink, var(--tone-secondary)); font-size: 12px; font-weight: 400; line-height: 17px; }
</style>
