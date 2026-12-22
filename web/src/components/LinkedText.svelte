<script lang="ts">
  import { markdownLinks } from "../lib/markdownLinks";
  import { markdownLinkAttributes } from "../lib/markdownPipeline";
  import { managedFileTargetFromLinkHref } from "../lib/artifactStrip";
  import { resolvePreview } from "../lib/filePreview";

  // A hover card or Settings row has no enclosing page viewer.
  let { text, standalone = false }: { text: string; standalone?: boolean } = $props();

  function destination(href: string) {
    const file = standalone && managedFileTargetFromLinkHref(href);
    if (!file) return href;
    const preview = resolvePreview(file);
    return preview.kind === "download" ? href : preview.previewHref ?? href;
  }
</script>

{#each markdownLinks(text) as part}
  {#if part.href}
    <a data-preview-tab-stop={standalone ? "" : undefined} data-link-hover-on href={destination(part.href)} title={part.title} {...markdownLinkAttributes(part.href)}>{part.text}</a>
  {:else}{part.text}{/if}
{/each}

<style>
  a { color:var(--accent-bright); text-decoration:underline; text-underline-offset:0.15em; }
</style>
