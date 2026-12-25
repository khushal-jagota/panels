<script lang="ts">
  import type { ConnectionCardRowBody } from "../../../../server/shared/conversationView";
  import { requestLines } from "../../lib/conversation/connectionCard";
  import CardRow from "./CardRow.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* The mail or the data that waits for an answer, whole. */
  let { body, settled = null }: { body: ConnectionCardRowBody; /** Stands as the label after the answer. */ settled?: string | null } = $props();
  const request = $derived(body.card.type === "action" ? requestLines(body.card.input) : null);
</script>

{#snippet icon()}<ServiceIcon service={body.card.service} name={body.card.service_name} />{/snippet}
{#if request}
  <CardRow {icon} label={settled ?? request.label} preview={settled ? body.words.title : request.preview}>
    {#if settled && body.words.detail}<p class="detail">{body.words.detail}</p>{/if}
    <div class="lines">{#each request.lines as line (line.name)}<div><span>{line.name}</span>{line.value}</div>{:else}<div>This tool gets no data.</div>{/each}</div>
  </CardRow>
{:else if settled}<CardRow {icon} label={settled} preview={body.words.title} />{/if}

<style>
  .lines { display:grid; gap:var(--cv-s2); max-height:360px; overflow:auto; overscroll-behavior:contain; color:var(--cv-t2); }
  .lines span { display:block; color:var(--cv-system-ink); font-size:var(--cv-type-caption); line-height:var(--cv-leading-caption); }
  .detail { margin:0; color:var(--cv-t2); }
</style>
