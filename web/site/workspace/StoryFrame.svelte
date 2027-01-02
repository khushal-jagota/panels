<script>
  // The sandbox cannot inspect another document or ask the app server to verify it.
  // Keep the story in its own document and load its script only when opened.
  import { stories } from "../../../server/sidebar/stories";
  let { href, label } = $props();
  const story = $derived(stories.find(({ id }) => href === `/files/stories/${id}/index.html`));
</script>

{#if story}
  <iframe
    class="managed-html-document"
    title={label}
    srcdoc={`<!doctype html><style>*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden;background:#141414}body{position:relative}</style><body><script src="./workspace-stories/${story.id}.js"><\/script>`}
  ></iframe>
{/if}

<style>
  iframe {
    width: 100%;
    min-height: 0;
    border: 0;
  }
</style>
