<script lang="ts">
  import { getContext } from "svelte";
  import { accountDetail } from "../../lib/conversation/accountCards";
  import { LIMIT_RETRY, resetTime, resetWords, type LimitRetry } from "../../lib/conversation/limitRetry";
  import { openComposerModelPicker } from "../../lib/conversation/modelPicker";
  import { openedLine } from "../../lib/conversation/openedRows";
  import type { UsageLimit } from "../../lib/conversation/transcript";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { limit, turn, again, limitedModel, createdAt, ...attributes }: {
    limit: UsageLimit; turn: string | null; again: boolean; limitedModel?: string; createdAt: number;
    [attribute: `data-${string}`]: string | undefined;
  } = $props();
  const chat = getContext<LimitRetry | undefined>(LIMIT_RETRY);
  const active = $derived(!!turn && chat?.latest === turn);
  const line = openedLine(() => active ? "closed-limit" : "past-limit");
  const open = $derived(active ? !line.open : line.open);
  const resetAt = $derived(resetTime(limit.sentence, createdAt));
  let now = $state(Date.now());
  $effect(() => {
    if ((!open && !active) || resetAt === null || resetAt <= now) return;
    const tomorrow = new Date(now);
    tomorrow.setHours(24, 0, 0, 0);
    const timer = setTimeout(() => now = Date.now(), Math.max(0, Math.min(+tomorrow, resetAt) - Date.now()));
    return () => clearTimeout(timer);
  });
  const reset = $derived(resetAt !== null && now >= resetAt);
  const label = $derived(reset ? "Limit has reset" : limit.thisModelOnly ? "Model used up" : "Account used up");
  const preview = $derived([limit.tool, limit.thisModelOnly && chat?.model(limitedModel), limit.account].filter(Boolean).join(", "));
  const when = $derived(resetAt === null ? `${limit.tool} does not say when it resets.` : resetWords(resetAt, now));
  const options = $derived((chat?.accounts ?? []).map(card => ({
    value: card.account_id, label: card.account_name ?? card.account_id,
    detail: accountDetail(card), disabled: !card.readiness.selectable
  })));
  const menu = $derived(options.length > 1);
  const help = $derived(limit.thisModelOnly ? " Another model can still work." :
    !limit.severalAccounts && !menu ? " You can also start a new chat with another program." : "");
  let picked = $state<string | null>(null);
  const chosen = $derived(picked ?? chat?.accountId ?? null);
  let pending = $state(false);
  let root = $state<HTMLElement | null>(null);

  async function retry() {
    if (!turn || !active || pending || !chat) return;
    pending = true;
    try { await chat.retry(turn, chosen); }
    finally { pending = false; }
  }
</script>

{#snippet details()}
  {#if !reset}
    <div class="cv-item-words" role="status">{again ? "Still used up. " : ""}{when}{help}</div>
  {/if}
  {#if active}
    <div class="cv-item-next account-acts">
      {#if limit.thisModelOnly && !reset}
        <button type="button" class="button button--secondary" data-conversation-status-choose-model onclick={() => openComposerModelPicker(root)}>Choose another model</button>
      {/if}
      {#if menu && chosen}
        <ChoiceMenu label="Account" {options} value={chosen} placeholder={limit.account ?? "Account"} onchange={value => picked = value} />
      {/if}
      <button type="button" class={`button button--${reset || chosen !== chat?.accountId ? "primary" : "secondary"}`} disabled={pending} onclick={retry}>Try again</button>
    </div>
  {/if}
{/snippet}

<div bind:this={root} role="alert">
  <ConversationItem icon="info" failed {label} {preview} {details} {open} onToggle={line.toggle}
    data-conversation-status-tone="error" {...attributes} />
</div>

<style>
  .account-acts { gap:var(--space-2); flex-wrap:wrap; }
</style>
