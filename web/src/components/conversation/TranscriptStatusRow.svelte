<script lang="ts">
  /** What came of a message that the person sent, under its bubble. */
  import type { Snippet } from "svelte";
  import type { TranscriptStatus } from "../../lib/conversation/transcript";
  import { openComposerModelPicker } from "../../lib/conversation/modelPicker";
  import { requestSignIn } from "../../lib/conversation/signInRequest";
  import SystemLine from "./SystemLine.svelte";
  import BackendWords from "./BackendWords.svelte";
  import DetailsChevron from "./DetailsChevron.svelte";

  let { status, actions: messageActions, ...attributes }: {
    status: TranscriptStatus;
    actions?: Snippet;
    [attribute: `data-${string}`]: string | undefined;
    role?: "status" | "alert";
  } = $props();

  let detailsOpen = $state(false);
  let root = $state<HTMLElement | null>(null);
  const uid = $props.id();
  const detailsId = `c2-status-details-${uid}`;

  let hasActions = $derived(messageActions !== undefined || status.action != null || status.detail !== null);
</script>

{#snippet lineActions()}
  {#if messageActions}{@render messageActions()}{/if}
  {#if status.action === "choose-model"}
    <button type="button" data-conversation-status-choose-model onclick={() => openComposerModelPicker(root)}>Choose another model</button>
  {:else if status.action === "sign-in"}
    <button type="button" data-conversation-status-sign-in onclick={() => requestSignIn(root)}>Sign in</button>
  {/if}
  {#if status.detail}
    <button type="button" aria-expanded={detailsOpen} aria-controls={detailsId} data-conversation-status-details onclick={() => (detailsOpen = !detailsOpen)}>
      Details<DetailsChevron open={detailsOpen} />
    </button>
  {/if}
{/snippet}

{#snippet backendWords()}
  {#if status.detail}<BackendWords id={detailsId} detail={status.detail} open={detailsOpen} />{/if}
{/snippet}

<div class="c2-status" bind:this={root}>
  <SystemLine align="end" actions={hasActions ? lineActions : undefined} below={status.detail ? backendWords : undefined}
    data-conversation-status-tone={status.tone} {...attributes}>
    {status.title}{#if status.next}{(/[.!?]$/).test(status.title) ? " " : ". "}<span data-conversation-status-next>{status.next}</span>{/if}
  </SystemLine>
</div>

<style>
  .c2-status { display: flex; flex-direction: column; align-self: flex-end; align-items: flex-end; min-width: 0; max-width: 100%; }
</style>
