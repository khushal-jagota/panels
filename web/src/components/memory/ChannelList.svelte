<script lang="ts">
  import { onMount } from "svelte";
  import type { MemoryChannel } from "../../../../server/memory_sources/contracts";
  import { changeSources, readChannels } from "../../lib/memory/sources";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";
  import "../settings/settings.css";

  /* The channels of one Slack account. Each press saves at once. */
  let { accountId }: { accountId: string } = $props();
  let channels = $state.raw<MemoryChannel[] | null>(null);
  let chosen = $state.raw<ReadonlySet<string>>(new Set());
  let error = $state<string | null>(null);
  let search = $state("");
  const found = $derived((channels ?? []).filter(({ name }) => name.toLowerCase().includes(search.trim().replace(/^#/, "").toLowerCase())));
  /** One save at a time, so that the last press is the last save. */
  let saves: Promise<void> = Promise.resolve();
  let saved: ReadonlySet<string> = new Set();
  let lastPress: ReadonlySet<string> = saved;

  async function read(): Promise<void> {
    error = null;
    try {
      const list = await readChannels(accountId);
      saved = chosen = new Set(list.filter(channel => channel.chosen).map(({ channel_id }) => channel_id));
      channels = list;
    } catch (problem) { error = errorMessage(problem); }
  }
  onMount(() => void read());
  function toggle(id: string): void {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    chosen = lastPress = next;
    error = null;
    saves = saves.then(async () => {
      try { await changeSources({ account_id: accountId, channels: [...next] }); saved = next; error = null; }
      catch (problem) { error = errorMessage(problem); }
      // A press that still waits has these channels too, so its own save decides.
      if (lastPress === next) chosen = saved;
    });
  }
</script>

{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if channels}
  {#if channels.length}
    <label class="settings-search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
      <input type="search" placeholder={`Search ${channels.length} channels`} aria-label="Search channels" autocomplete="off" bind:value={search} />
    </label>
    <div class="channels" role="group" aria-label="Channels">
      {#each found as channel (channel.channel_id)}
        <button type="button" role="checkbox" class="disclosure-row" aria-checked={chosen.has(channel.channel_id)} onclick={() => toggle(channel.channel_id)}>
          <i aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7" /></svg></i><span>#{channel.name}</span>{#if channel.private}<small>Private</small>{/if}
        </button>
      {/each}
    </div>
    {#if found.length === 0}<p class="hint">No channel has that name.</p>{/if}
  {:else}
    <p class="hint">This account is in no channel yet.</p>
  {/if}
  <p class="hint">Direct messages are not read. Busy channels use more tokens.</p>
{:else if error}
  <Button class="wide" onclick={() => void read()}>Try again</Button>
{:else}
  <RowSkeletons rows={4} label="Loading the channels…" />
{/if}

<style>
  .channels { margin:0 calc(-1 * var(--space-2)); max-height:288px; overflow:auto; }
  .channels button { display:flex; align-items:center; gap:10px; width:100%; min-height:36px; padding:0 var(--space-2); border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font:var(--weight-small) var(--type-row) var(--font-ui); text-align:start; cursor:pointer; }
  .channels span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .channels small { font-size:var(--type-small); color:var(--tone-tertiary); }
  i { flex:none; display:grid; place-items:center; width:18px; height:18px; border-radius:5px; background:var(--surface-input); box-shadow:inset 0 0 0 1px rgb(var(--lift-rgb) / 12%); }
  i svg { width:12px; height:12px; fill:none; stroke:var(--button-primary-ink); stroke-width:2; stroke-linecap:round; stroke-linejoin:round; opacity:0; }
  [aria-checked="true"] i { background:var(--button-primary-fill); box-shadow:none; }
  [aria-checked="true"] i svg { opacity:1; }
  p.hint { margin:var(--space-3) 0; font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); text-align:center; }
  p.error { margin:0 0 var(--space-3); font-size:var(--type-small); color:var(--accent-error); }
  @media (max-width:720px) { .channels button { min-height:42px; } }
</style>
