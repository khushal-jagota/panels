<script lang="ts">
  /** Where the person gets a key for search by meaning, and the place to paste it. */
  import { searchService, type SearchServiceId } from "../../lib/memory/memory";
  import Button from "../Button.svelte";
  import SearchServices from "./SearchServices.svelte";
  import "../settings/settings.css";
  let { id = $bindable(), key = $bindable(), problem, onenter }: { id: SearchServiceId; key: string; problem: string | null; onenter: () => void } = $props();
  const service = $derived(searchService(id));
</script>

<SearchServices service={id} onchange={next => { id = next; key = ""; }} />
<ol class="memory-card">
  <li><span>Make an account at {service.name}</span><Button href={service.url} target="_blank" rel="noreferrer">Open {service.name}</Button></li>
  {#if service.id === "voyage"}<li><span>Add a payment card there<small>Without one, Voyage answers only a few times a minute.</small></span></li>
  {:else if service.id === "google"}<li><span>Set up payment there, if you need more<small>Google has a free tier. Above it, you pay for what you use.</small></span></li>
  {:else}<li><span>Set up payment there<small>{service.name} charges for what you use.</small></span></li>{/if}
  <li><span>Open API keys, and create a key</span></li>
  <li><label><span>Paste the key here</span><input class="settings-input" type="password" autocomplete="off" bind:value={key} aria-invalid={!!problem} aria-describedby="key-problem"
    onkeydown={event => { if (event.key === "Enter") { event.preventDefault(); onenter(); } }} />{#if problem}<span id="key-problem" class="office-problem" role="alert">{problem}</span>{/if}</label></li>
</ol>

<style>
  small { color: var(--office-card-secondary); font-size: 12px; font-weight: 400; line-height: 17px; }
  ol { margin: 0; padding: 0; list-style: none; counter-reset: step; color: var(--office-strong); font: 14px/20px var(--font-ui); }
  li { position: relative; display: flex; align-items: center; gap: var(--space-3); min-height: 48px; padding: 9px 14px 9px 46px; counter-increment: step; }
  li::before { content: counter(step); position: absolute; left: 14px; top: 14px; width: 20px; height: 20px; border-radius: var(--radius-pill); background: var(--surface-input); font-size: 12px; text-align: center; }
  li + li::after { content: ""; position: absolute; top: 0; left: 46px; right: 14px; border-top: var(--border-hairline) solid var(--border-color); }
  li > span { flex: 1; min-width: 0; }
  li small { display: block; }
  li label { flex: 1; display: grid; gap: 6px; padding: 5px 0 4px; }
</style>
