<script lang="ts">
  /** Stands at the end of the messages that are here while there are more. */
  import Button from '../../Button.svelte';
  let { failed, words, more, onmore, onretry }: {
    failed: boolean; words: string; onretry: () => void;
    /** The button's words while the chat waits for the User to ask for more. */
    more: string | null; onmore: () => void;
  } = $props();
</script>

<div class="history-gap" data-conversation-history-gap>
  {#if failed}
    <p role="alert">{words} <Button variant="ghost" onclick={onretry}>Try again</Button></p>
  {:else if more}
    <p><Button variant="ghost" onclick={onmore}>{more}</Button></p>
  {:else}
    <span style:width="72%"></span><span style:width="58%"></span><span style:width="66%"></span><span style:width="34%"></span>
  {/if}
</div>

<style>
  .history-gap { box-sizing:border-box; flex:none; display:flex; flex-direction:column; justify-content:center; gap:var(--space-3); height:112px; overflow-anchor:none; }
  span { height:9px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  p { margin:0; text-align:center; color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
