<script lang="ts">
  import SourceArchive from "./SourceArchive.svelte";
  import type { MemoryLink } from "../../../../server/memory_sources/contracts";
  import { changeSources, COULD_NOT_READ, KIND_LABEL } from "../../lib/memory/sources";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import "../settings/settings.css";

  /* The public videos, podcasts and blogs of the person. */
  let { links }: { links: readonly MemoryLink[] } = $props();
  let adding = $state(false);
  let address = $state("");
  let busy = $state<string | null>(null);
  let error = $state<{ at: string; text: string } | null>(null);

  async function change(at: string, body: Parameters<typeof changeSources>[0]): Promise<boolean> {
    busy = at;
    error = null;
    try { await changeSources(body); return true; }
    catch (problem) { error = { at, text: errorMessage(problem) }; return false; }
    finally { busy = null; }
  }
  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (address.trim() && !busy && await change("add", { add_link: address.trim() })) { address = ""; adding = false; }
  }
  const focus = (input: HTMLInputElement) => input.focus();
  const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
</script>

{#snippet link()}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13.5a4 4 0 0 0 6 .4l2.6-2.6a4 4 0 0 0-5.7-5.7L11.5 7M14 10.5a4 4 0 0 0-6-.4l-2.6 2.6a4 4 0 0 0 5.7 5.7L12.5 17" /></svg>{/snippet}

<SettingsRow label="Your videos, podcasts and blogs" lead={link} rowId="memory:links" error={error?.at === "add" ? error.text : null}>
  {#snippet description()}
    {#if adding}
      <form class="add" id="memory-add-link" onsubmit={add}><input class="settings-input" aria-label="Link" placeholder="Link to a channel, a podcast or a blog" inputmode="url" autocomplete="off" spellcheck="false" use:focus bind:value={address}
        onkeydown={event => { if (event.key === "Escape") { event.preventDefault(); adding = false; } }} /></form>
    {:else}Public links. No sign-in.{/if}
  {/snippet}
  {#snippet control()}
    {#if adding}<button type="submit" form="memory-add-link" class="button button--secondary" disabled={busy !== null || !address.trim()}>Add</button>
    {:else}<Button variant="ghost" onclick={() => { adding = true; error = null; }}>Add link</Button>{/if}
  {/snippet}
</SettingsRow>
{#each links as item (item.link_id)}
  <SettingsRow label={short(item.url)} lead={link} rowId={`memory:link:${item.link_id}`} error={error?.at === item.link_id ? error.text : null}>
    {#snippet description()}{KIND_LABEL[item.kind]}.{item.unreadable ? ` ${COULD_NOT_READ}` : ""} <SourceArchive source={`link-${item.link_id}`} name={short(item.url)} />{/snippet}
    {#snippet control()}<Button variant="ghost" aria-label={`Remove ${short(item.url)}`} disabled={busy !== null} onclick={() => void change(item.link_id, { remove_link: item.link_id })}>Remove</Button>{/snippet}
  </SettingsRow>
{/each}

<style>
  .add { margin-top:var(--space-2); }
  .add .settings-input { width:100%; }
</style>
