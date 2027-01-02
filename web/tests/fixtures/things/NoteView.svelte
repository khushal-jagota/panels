<script lang="ts">
  import { ThingControls, type ThingViewProps } from "../../../src/lib/things";
  let { id, part, readOnly, version }: ThingViewProps = $props();
  let typed = $state("");
</script>
{#if part !== "quiet"}<ThingControls>{#snippet controls()}<button data-from-view>Share</button>{/snippet}</ThingControls>{:else}<ThingControls noMessageBox />{/if}
<article data-note={id} data-part={part} data-version={version}><input bind:value={typed} readonly={readOnly} /></article>
