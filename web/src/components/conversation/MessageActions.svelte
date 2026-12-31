<script lang="ts">
  import { messageCopyText, messageTimeLabel } from "../../lib/conversation/transcript";
  import { copyToClipboard } from "../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  let { content, createdAt = null }: {
    content: readonly { piece: string; text?: string }[];
    createdAt?: number | null;
  } = $props();
  const copyText = $derived(messageCopyText(content));
  const time = $derived(messageTimeLabel(createdAt));
  let copied = $state<"idle" | "copied" | "failed">("idle");
  let timer: ReturnType<typeof setTimeout> | null = null;
  async function copy(): Promise<void> {
    copied = await copyToClipboard(copyText) ? "copied" : "failed";
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; copied = "idle"; }, COPIED_MARK_MS);
  }
  $effect(() => () => { if (timer !== null) clearTimeout(timer); });

  let actions = $state<HTMLDivElement | null>(null);
  let pointed = $state(false);
  $effect(() => {
    const message = actions?.parentElement;
    if (!message) return;
    const enter = (): void => { pointed = true; };
    const leave = (): void => { pointed = false; };
    message.addEventListener("pointerenter", enter);
    message.addEventListener("pointerleave", leave);
    return () => {
      message.removeEventListener("pointerenter", enter);
      message.removeEventListener("pointerleave", leave);
    };
  });
  $effect(() => {
    const message = actions?.parentElement;
    if (!message) return;
    if (pointed) message.setAttribute("data-message-actions-reach", "");
    else message.removeAttribute("data-message-actions-reach");
  });

  let tapped = $state(false);
  $effect(() => {
    const message = actions?.parentElement;
    if (!message || typeof window === "undefined" || !window.matchMedia?.("(hover: none)").matches) return;
    const onTap = (event: Event): void => {
      if (event.target instanceof Element && event.target.closest("a, button, input, textarea, [role='button']") && !actions?.contains(event.target)) return;
      tapped = true;
    };
    const onElsewhere = (event: Event): void => {
      if (!(event.target instanceof Node) || !message.contains(event.target)) tapped = false;
    };
    message.addEventListener("click", onTap);
    document.addEventListener("pointerdown", onElsewhere, true);
    return () => { message.removeEventListener("click", onTap); document.removeEventListener("pointerdown", onElsewhere, true); };
  });
</script>

{#if time || copyText}
  <div class="message-actions" class:is-shown={pointed} class:is-tapped={tapped} data-message-actions bind:this={actions}>
    {#if time}<time class="message-time" datetime={time.iso} title={time.full}><span class="message-day">{time.short.slice(0, -time.clock.length)}</span>{time.clock}</time>{/if}
    {#if copyText}
      {@const label = copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}
      <button type="button" class="message-action" data-message-copy title={copied === "idle" ? "Copy this message" : label} aria-label={copied === "idle" ? "Copy this message" : label} onclick={() => void copy()}>
        <svg class="message-action-glyph" viewBox="0 0 16 16" aria-hidden="true">
          {#if copied === "copied"}<path d="m3.5 8.5 3 3 6-7" />{:else}<rect x="5.25" y="5.25" width="8" height="8" rx="1.5" /><path d="M10.75 5.25V4a1.25 1.25 0 0 0-1.25-1.25H4A1.25 1.25 0 0 0 2.75 4v5.5A1.25 1.25 0 0 0 4 10.75h1.25" />{/if}
        </svg>
      </button>
      <span class="message-action-status" role="status">{copied === "idle" ? "" : label}</span>
    {/if}
  </div>
{/if}

<style>
  .message-actions {
    position: absolute;
    inset-block-start: calc(100% + var(--cv-hover-row-offset));
    inset-inline-start: var(--sent-room, 0);
    /* Above the message's reach (its ::after), so the pointer lands on the row's buttons. */
    z-index: 1;
    box-sizing: border-box;
    block-size: var(--cv-hover-row-height);
    display: flex;
    align-items: center;
    gap: var(--cv-s1);
    color: var(--cv-t3);
    font-family: var(--cv-font);
    font-size: var(--cv-type-caption);
    line-height: var(--cv-leading-caption);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--cv-dur-fast) var(--cv-ease-out);
  }
  :global(.chat-u) > .message-actions {
    inset-inline-start: auto;
    inset-inline-end: 0;
  }
  @media (hover: hover) {
    .message-actions { pointer-events: auto; }
  }
  .message-actions.is-shown,
  .message-actions:focus-within,
  .message-actions.is-tapped {
    opacity: 1;
    pointer-events: auto;
  }
  :global([data-message-actions-reach])::after {
    content: "";
    position: absolute;
    inset-inline: 0;
    inset-block-start: 100%;
    block-size: calc(var(--cv-hover-row-offset) + var(--cv-hover-row-height));
  }
  .message-action {
    display: inline-grid;
    place-items: center;
    inline-size: var(--cv-hover-row-height);
    block-size: var(--cv-hover-row-height);
    padding: 0;
    border: 0;
    border-radius: var(--cv-r-md);
    background: transparent;
    color: var(--cv-t3);
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .message-action:hover { background: var(--cv-control); color: var(--cv-t1); } }
  .message-action:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: var(--cv-focus-offset); }
  .message-action-glyph {
    flex: none;
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .message-action-status:empty { display: none; }
  .message-time { padding-inline: 0; }
  @media (prefers-reduced-motion: reduce) { .message-actions, .message-action { transition: none; } }
</style>
