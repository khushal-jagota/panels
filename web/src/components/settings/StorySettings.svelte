<script lang="ts">
  import { stories } from "../../../../server/sidebar/stories";
  import { settingsHref } from "../../lib/settings/address";
  import { mutateJson } from "../../lib/mutate";
  import { appearance } from "../../lib/appearance.svelte";
  import ManagedHtmlDocument from "../ManagedHtmlDocument.svelte";
  import PageLine from "../pageHeader/PageLine.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  let { detail }: { detail: string | null } = $props();
  const story = $derived(stories.find(entry => entry.id === detail));
  $effect(() => {
    if (story) void mutateJson(`/api/sidebar/stories/${story.id}/opened`, { method: "POST" })
      .catch(error => console.warn("Cannot save the story as read", error));
  });
</script>

{#if story}
  <section class="story" style:color-scheme={appearance.theme}>
    <PageLine facts={[{ label: "Stories", href: settingsHref("stories") }, story.title]} />
    <ManagedHtmlDocument focusOnOpen href={`/files/stories/${story.id}/index.html`} label={story.title} />
  </section>
{:else}
  <SettingsPage title="Stories">
    <SettingsSection first>
      {#each stories as entry (entry.id)}
        <SettingsRow label={entry.title} description={entry.line} href={settingsHref("stories", entry.id)} />
      {/each}
    </SettingsSection>
  </SettingsPage>
{/if}

<style>
  .story { display:flex; flex-direction:column; height:100%; min-height:0; }
  .story > :global(.managed-html-document) { flex:1; }
  .story > :global([data-page-line]) { flex:none; padding-inline:var(--space-4); }
</style>
