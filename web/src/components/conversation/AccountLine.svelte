<script lang="ts">
  /* The line above the message box about an account: the next conversation uses another one, or the
     account of this one was removed. */
  import Button from "../Button.svelte";
  import { newConversationConfirm } from "../../lib/pageHeader/logic/conversationMenu";
  import { errorMessage } from "../../lib/ui";

  let { line, messagesWaitInTheQueue, onNewConversation }: {
    line: { text: string; undo?: () => Promise<void> };
    messagesWaitInTheQueue: boolean;
    onNewConversation?: () => void;
  } = $props();
  let armed = $state(false);
  let failure = $state<string | null>(null);
  $effect(() => { void line.text; armed = false; failure = null; });

  async function undo(): Promise<void> {
    failure = null;
    try { await line.undo?.(); } catch (error) { failure = errorMessage(error); }
  }
  function startNew(): void {
    if (!armed) { armed = true; return; }
    armed = false;
    onNewConversation?.();
  }
</script>

<div class="account-line" role="status" data-conversation-account-line>
  <span>{line.text}{#if failure}{" "}<span class="failure">{failure}</span>{/if}</span>
  {#if line.undo}
    <Button variant="ghost" onclick={() => void undo()}>Undo</Button>
    <Button variant="secondary" onclick={startNew}>{armed ? newConversationConfirm(messagesWaitInTheQueue) : "New conversation"}</Button>
  {/if}
</div>

<style>
  .account-line { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-2); padding:0 0 var(--space-2) var(--space-3); color:var(--tone-secondary); font-size:var(--type-row); }
  .account-line > span { flex:1 1 240px; }
  .failure { color:var(--accent-error); }
</style>
