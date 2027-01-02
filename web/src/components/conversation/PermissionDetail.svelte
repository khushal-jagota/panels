<script lang="ts">
  import { visible } from "../../lib/conversation/connectionCard";
  import ItemIcon from "./items/ItemIcon.svelte";

  let { title, detail, review = false }: { title:string; detail:string; review?:boolean } = $props();
  const changes = new Map([["add","New"],["update","Changed"],["delete","Deleted"]]);
</script>

{#if title === "Change files"}
  <div data-conversation-ask-detail data-review-ask-detail={review || undefined}>
    {#each visible(detail).split("\n") as line, index (index)}
      {@const change = changes.get(line.slice(0, line.indexOf(" ")))}
      {#if change}
        <div class="file"><ItemIcon name="read" /><span>{line.slice(line.indexOf(" ") + 1)}</span><small class:deleted={change === "Deleted"}>{change}</small></div>
      {:else}<pre>{line}</pre>{/if}
    {/each}
  </div>
{:else}<pre data-review-ask-detail={review || undefined} data-conversation-ask-detail>{visible(detail)}</pre>{/if}

<style>
  .file { display:flex; align-items:center; gap:12px; min-height:26px; }
  .file span { flex:1; white-space:pre-wrap; }
  small { color:var(--tone-secondary); font-size:12.5px; }
  .deleted { color:var(--cv-danger); }
</style>
