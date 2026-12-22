<script lang="ts">
  /** The thread's one line for a message that did not arrive: the red dot, "Not delivered ·
   *  <reason>", its one primary action, and the rest in "…". The person's own message draws it
   *  under the bubble, and a Worker step under its decisions. */
  import MessageMenu, { type MessageMenuAction } from './items/MessageMenu.svelte';

  let { outcome = "Not delivered", reason, detail = null, primary = null, menuActions, busy = false, align = "end" }: {
    outcome?: string;
    reason: string;
    /** The full words of the failure, on hover. */
    detail?: string | null;
    primary?: { label: string; busyLabel: string; title: string; run: () => void; attributes?: Record<`data-${string}`, string | undefined> } | null;
    menuActions: readonly MessageMenuAction[];
    busy?: boolean;
    align?: "start" | "end";
  } = $props();
</script>

<div class="c2-undelivered" class:c2-undelivered--start={align === "start"} role="alert" data-conversation-message-status="error">
  <span class="c2-undelivered-dot" aria-hidden="true"></span>
  <span class="c2-undelivered-reason" data-conversation-status-next title={detail ?? undefined}>{outcome}<span aria-hidden="true">{" · "}</span>{reason}</span>
  {#if primary}
    <button type="button" class="c2-undelivered-act" {...primary.attributes} title={primary.title} disabled={busy} onclick={() => primary.run()}>{busy ? primary.busyLabel : primary.label}</button>
  {/if}
  <MessageMenu actions={menuActions} disabled={busy} />
</div>

<style>
  /* Not delivered: one status line under the message, the primary action, the rest in "…". */
  .c2-undelivered {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--cv-s2);
    margin-block-start: var(--cv-s2);
    color: var(--cv-system-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    font-weight: var(--cv-weight-body);
    line-height: var(--cv-leading-meta);
  }
  .c2-undelivered--start { justify-content: flex-start; }
  .c2-undelivered-dot { flex: none; width: 6px; height: 6px; margin-right: -2px; border-radius: 50%; background: var(--cv-failure-ink); }
  .c2-undelivered-reason { min-width: 0; overflow-wrap: anywhere; }
  .c2-undelivered-act {
    flex: none;
    height: 24px;
    padding: 0 var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-md);
    background: none;
    color: var(--cv-system-action-ink);
    font: inherit;
    font-weight: var(--cv-weight-label);
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .c2-undelivered-act:hover:not(:disabled) { background: var(--cv-control); color: var(--cv-hover-ink); } }
  .c2-undelivered-act:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .c2-undelivered-act:disabled { color: var(--cv-system-ink); cursor: default; }
  @media (prefers-reduced-motion: reduce) {
    .c2-undelivered-act { transition: none; }
  }
</style>
