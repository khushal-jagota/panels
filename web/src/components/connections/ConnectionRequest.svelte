<script lang="ts">
  import ServiceIcon from "./ServiceIcon.svelte";
  import KeyIcon from "./KeyIcon.svelte";
  import type { ConnectionCardPart } from "../../../../server/shared/conversationView";
  import { visible } from "../../lib/conversation/connectionCard";

  let { parts, reply, card }: {
    parts:ConnectionCardPart[];
    reply:Record<string,string> | null;
    card:import("../../../../server/shared/conversationView").ConnectionCard;
  } = $props();
</script>

{#if reply}
  <div class="chat">
    {#if reply.message}<div class="bubble" dir="auto">{visible(reply.original ?? "")}</div>{/if}
    {#if reply.fileId}
      <a class="bubble mine" href={"/files/connections/" + reply.fileId} target="_blank" rel="noreferrer">
        {reply.format === "photo" ? "Photo" : "File"} · {visible(reply.filename ?? "")} ({reply.size} bytes)
      </a>
    {/if}
    {#if reply.reply}<div class="bubble mine" dir="auto">{visible(reply.reply)}</div>{/if}
  </div>
{:else}
  <div class="parts">
  {#each parts as part, index (index)}
    {#if part.strong !== undefined}<strong>{part.strong}</strong>
    {:else if part.code !== undefined}<pre data-command-text={card.type === "command" || undefined}>{part.code}</pre>
    {:else if part.row !== undefined}
      {@const branch = card.type === "action" && card.done_by !== "connector" && (part.v === "Deleted" || part.v === "New commits")}
      <div class="row" class:item={branch || card.type === "command" || card.type === "permission_change"}>
        {#if branch}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3">
            <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="4" r="1.5"/><path d="M4 5v6M12 6q0 3-4 3t-4 2"/>
          </svg>
        {:else if card.type === "command"}
          <div class="mark">
            {#if part.service_id}<ServiceIcon service={part.service_id} name={part.row} />
            {:else}<KeyIcon />{/if}
          </div>
        {/if}
        <span>{part.row}</span><span class:deleted={branch && part.v === "Deleted"}>{part.v}</span>
      </div>
    {:else}
      <div class="text">{#if part.label}<span class="label">{part.label}</span>{/if}{#if part.mono}<pre>{part.text}</pre>{:else}{part.text}{/if}</div>
    {/if}
  {/each}
  </div>
{/if}

<style>
  .parts { display:grid; grid-template-columns:fit-content(40%) minmax(0,1fr); gap:4px 16px; }
  .parts > * { grid-column:1/-1; }
  .row { display:grid; grid-template-columns:subgrid; grid-column:1/-1; gap:16px; align-items:baseline; }
  .row span:first-child,.label { font-size:12.5px; color:var(--tone-secondary); }
  .row.item { display:flex; justify-content:space-between; align-items:center; min-height:26px; }
  .row.item span:first-of-type { min-width:0; flex:1; font-size:inherit; color:var(--tone-primary); }
  .row.item span:last-child { max-width:68%; font-size:12.5px; }
  .mark { display:flex; margin-right:-8px; }
  .deleted { color:var(--cv-danger); }
  strong { font-weight:500; color:var(--tone-strong); }
  .label { display:block; }
  .text,.row,strong,.bubble { white-space:pre-wrap; }
  .row+.text,.row+pre,.text+.text { margin-top:6px; }
  .chat { display:grid; gap:8px; padding:3px 0; }
  .bubble { max-width:80%; width:fit-content; padding:7px 12px; border-radius:14px; background:var(--page-card-fill); }
  .mine { margin-left:auto; background:var(--button-primary-fill); color:var(--button-primary-ink); }
</style>
