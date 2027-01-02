<script lang="ts">
  /** A turn that failed or stopped. The card holds what the backend said and the next step. */
  import { openComposerModelPicker } from "../../lib/conversation/modelPicker";
  import { requestSignIn } from "../../lib/conversation/signInRequest";
  import LimitItem from "./LimitItem.svelte";
  import { usageLimit, statusReason, type TranscriptStatus } from "../../lib/conversation/transcript";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { status, turn = null, again = false, limitedModel = undefined, createdAt = 0, ...attributes }: { turn?: string | null; again?: boolean; limitedModel?: string; createdAt?: number; status: TranscriptStatus; [attribute: `data-${string}`]: string | undefined } = $props();

  const failed = $derived(status.tone === "error");
  const limit = $derived(failed ? usageLimit(status.title) : null);
  const reason = $derived(/overloaded_error|model (?:was|is) busy/i.test(status.detail ?? "") ? "The model was busy" : statusReason(status));
  let root = $state<HTMLElement | null>(null);
</script>

{#snippet card()}
  <div class="cv-item-words">{status.title}{#if status.next}{" "}<span data-conversation-status-next>{status.next}</span>{/if}</div>
  {#if status.detail}<pre data-conversation-status-detail>{status.detail}</pre>{/if}
  {#if status.action === "choose-model"}
    <div class="cv-item-next"><button type="button" class="cv-button cv-button--secondary cv-button--small" data-conversation-status-choose-model onclick={() => openComposerModelPicker(root)}>Choose another model</button></div>
  {:else if status.action === "sign-in"}
    <div class="cv-item-next"><button type="button" class="cv-button cv-button--secondary cv-button--small" data-conversation-status-sign-in onclick={() => requestSignIn(root)}>Sign in</button></div>
  {/if}
{/snippet}

{#if limit}
  <LimitItem {limit} {turn} {again} {limitedModel} {createdAt} {...attributes} />
{:else}
<div bind:this={root} role={failed ? "alert" : "status"}>
  <ConversationItem icon={failed ? "info" : "stop"} {failed} label={failed ? "This turn failed" : status.title} preview={failed ? reason : null}
    details={failed ? card : undefined} copyText={status.detail ? () => status.detail ?? "" : undefined}
    data-conversation-status-tone={status.tone} {...attributes} />
</div>
{/if}
