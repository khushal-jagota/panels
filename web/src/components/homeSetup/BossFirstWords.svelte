<script lang="ts">
  /** What The Boss says after the setup, before an agent can speak. */
  import { createQuery } from "@tanstack/svelte-query";
  import type { FirstTask } from "../../../../server/home_setup/contracts";
  import { SIGN_IN_REQUEST_EVENT, type SignInRequest } from "../../lib/conversation/signInRequest";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { codeLater } from "../../lib/homeSetup/codeLater.svelte";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import MessagePieces from "../conversation/MessagePieces.svelte";

  let { task }: { task: FirstTask } = $props();
  const drivers = createQuery(() => queries.drivers());
  const agent = $derived(onTheirWay(homeAgents.agents(drivers.data?.drivers ?? []), homeAgents.started)[0]);
  const words = $derived(task.waits_for === "agent" && task.text !== null
    ? agent?.state === "install_failed" ? `${agent.label} did not install. I start this when an agent is ready.`
      : agent ? `I start it when ${agent.label} is ready.` : "I start this when an agent is ready."
    : task.waits_for === "code" ? task.text !== null ? "Coding needs your code for this." : "I am ready. Coding has no code yet."
      : task.text === null ? "I am ready. What do you want done?" : null);
  function signIn(): void {
    window.dispatchEvent(new CustomEvent<SignInRequest>(SIGN_IN_REQUEST_EVENT, { detail: { backendKey: agent!.key, machineId: null } }));
  }
</script>

<div class="first-words" data-boss-first-words>
  {#if task.text !== null}<article class="chat-u"><MessagePieces bubble content={[{ piece: "text", text: task.text }]} conversationId="" /></article>{/if}
  {#if words}
    <article class="chat-a">
      <p>{words}</p>
      {#if task.waits_for === "code"}<Button onclick={() => { codeLater.open = true; }}>Connect GitHub</Button>
      {:else if task.waits_for === "agent" && agent?.state === "sign_in"}<Button onclick={signIn}>Sign in</Button>{/if}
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
