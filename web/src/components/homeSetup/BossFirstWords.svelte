<script lang="ts">
  /** What The Boss says after the setup, before an agent can speak. */
  import { createQuery } from "@tanstack/svelte-query";
  import type { FirstTask } from "../../../../server/home_setup/contracts";
  import { backendLabel } from "../../lib/drivers/presentation";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { bossFirstWords } from "../../lib/homeSetup/bossFirstWords";
  import { officeLater } from "../../lib/homeSetup/officeLater.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import MessagePieces from "../conversation/MessagePieces.svelte";

  let { task }: { task: FirstTask } = $props();
  const drivers = createQuery(() => queries.drivers());
  const didNotInstall = $derived(!!homeAgents.cards?.find(card => card.backend_key === task.agent && !card.installed && card.install_failure));
  const words = $derived(bossFirstWords(task, backendLabel(task.agent, drivers.data?.drivers), didNotInstall));
</script>

<div class="first-words" data-boss-first-words>
  {#if task.text !== null}<article class="chat-u"><MessagePieces bubble content={[{ piece: "text", text: task.text }]} conversationId="" /></article>{/if}
  {#if words}
    <article class="chat-a">
      <div class="message-words">
      <p>{words}</p>
      {#if task.waits_for === "code"}<Button onclick={() => { officeLater.step = "code"; }}>Connect GitHub</Button>
      {:else if task.waits_for === "agent"}<Button onclick={() => { officeLater.step = "agent"; }}>Choose your agents</Button>{/if}
      </div>
    </article>
  {/if}
</div>

<style>
  .first-words { flex: none; display: flex; flex-direction: column; align-items: flex-start; gap: var(--cv-gap-turn); align-self: stretch; margin-top: auto; }
  .chat-u { align-self: flex-end; }
  .chat-a { position: relative; }
  p { margin: 0; }
  .chat-a :global(.button) { margin-top: var(--space-3); }
</style>
