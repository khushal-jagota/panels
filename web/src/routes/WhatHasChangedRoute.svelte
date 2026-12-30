<script lang="ts">
  import { visit } from "../lib/pageMove/visit";
  /** The page of the release. It has its own look, so only the line over it is ours. */
  import ManagedHtmlDocument from "../components/ManagedHtmlDocument.svelte";
  import PageLine from "../components/pageHeader/PageLine.svelte";
  import { appearance } from "../lib/appearance.svelte";
  import { hearFileLinks } from "../lib/pageMove/artifactViewer.svelte";

  const open = (hash: string) => { visit(hash); };
</script>

<section class="what-has-changed" style:color-scheme={appearance.theme} data-what-has-changed>
  <PageLine facts={["What has changed"]} />
  <ManagedHtmlDocument href="/files/what-has-changed/index.html" label="What has changed" registerArtifactFrame={(frame) => hearFileLinks(frame, open, open)} />
</section>

<style>
  .what-has-changed { display:flex; flex-direction:column; width:100%; height:100%; min-height:0; }
  /* On a phone, the line stands here and not in the frame of the window. */
  .what-has-changed > :global([data-page-line]) { flex:none; padding-inline:var(--space-4); }
  .what-has-changed > :global(.managed-html-document) { flex:1; }
</style>
