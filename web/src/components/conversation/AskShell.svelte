<script lang="ts">
  import LinkedText from "../LinkedText.svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    kind,
    eyebrow,
    context,
    title,
    titleId,
    description = null,
    children,
    footerStart,
    footerEnd,
    replyStrip,
    onStop,
    stopDisabled = false,
    framed = true,
    ...rest
  }: {
    kind: "question" | "permission" | "credential" | "proposal";
    eyebrow: string;
    context?: Snippet;
    title: string;
    titleId?: string;
    description?: string | null;
    children?: Snippet;
    footerStart?: Snippet;
    footerEnd?: Snippet;
    replyStrip?: Snippet;
    onStop?: () => void;
    stopDisabled?: boolean;
    framed?: boolean;
  } & Omit<HTMLAttributes<HTMLElement>, "title"> = $props();
</script>

<section class="cv-ask" class:is-framed={framed} data-ask-shell data-ask-kind={kind} {...rest}>
  <div class="cv-ask-body">
    <div class="cv-ask-eyebrow">
      <span class="cv-ask-dot" aria-hidden="true"></span>
      <span class="cv-ask-need">{eyebrow}</span>
      {#if onStop || context}
        <span class="cv-ask-context">
          {#if onStop}
            <button type="button" class="cv-ask-stop" data-conversation-stop={true} data-conversation-ask-stop
              title="Stop turn" disabled={stopDisabled} onclick={() => onStop?.()}><svg class="cv-ask-stop-mark" viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="2" /></svg>Stop turn</button>
          {/if}
          {#if context}{@render context()}{/if}
        </span>
      {/if}
    </div>
    <h3 class="cv-ask-title" id={titleId}><LinkedText text={title} /></h3>
    {#if description}<p class="cv-ask-description"><LinkedText text={description} /></p>{/if}
    {#if children}<div class="cv-ask-content">{@render children()}</div>{/if}
  </div>
  {#if footerStart || footerEnd}
    <div class="cv-ask-footer">
      {#if footerStart}<div class="cv-ask-footer-start">{@render footerStart()}</div>{/if}
      {#if footerEnd}<div class="cv-ask-footer-end">{@render footerEnd()}</div>{/if}
    </div>
  {/if}
  {#if replyStrip}<div class="cv-ask-reply">{@render replyStrip()}</div>{/if}
</section>

<style>
  .cv-ask {
    min-width: 0;
    width: 100%;
    box-sizing: border-box;
    color: var(--cv-t2);
    font-family: var(--cv-font);
    overflow-wrap: anywhere;
    animation: cv-ask-in var(--cv-dur-base) var(--cv-ease-out);
  }
  .cv-ask.is-framed {
    background: var(--cv-surface);
    border: 1px solid var(--cv-surface-edge);
    border-radius: var(--cv-surface-radius);
  }
  .cv-ask-body { padding: var(--cv-s4) 20px 0; min-width: 0; }
  .cv-ask-eyebrow {
    display: flex;
    align-items: center;
    gap: var(--cv-s2);
    min-width: 0;
    min-height: 32px;
    color: var(--cv-accent);
    font: var(--cv-weight-label) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
  }
  .cv-ask-dot { flex: none; width: 8px; height: 8px; margin-inline: var(--cv-s1); border-radius: var(--cv-r-pill); background: var(--cv-accent); }
  .cv-ask-need { flex: none; }
  .cv-ask-context {
    display: inline-flex;
    align-items: center;
    gap: 0;
    min-width: 0;
    margin-inline-start: auto;
    color: var(--cv-t3);
    font-weight: var(--cv-weight-body);
    font-variant-numeric: tabular-nums;
  }
  .cv-ask-context :global(.cv-icon-button) { width: 32px; height: 32px; }
  .cv-ask-context :global(.cv-icon-button:disabled) { color: var(--cv-disabled-ink); cursor: default; pointer-events: none; }
  .cv-ask-context :global(.count) { margin-inline: 0 var(--cv-s1); }
  .cv-ask-title {
    margin: var(--cv-s2) 0 0;
    color: var(--cv-ink);
    font: var(--cv-weight-title) var(--cv-type-ui)/24px var(--cv-font);
  }
  .cv-ask-description {
    margin: var(--cv-s2) 0 0;
    color: var(--cv-t3);
    font: var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
  }
  .cv-ask-content { margin-block-start: var(--cv-s4); min-width: 0; }
  .cv-ask-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cv-s2);
    padding: var(--cv-s4) var(--cv-s4) var(--cv-s4) var(--cv-s2);
  }
  .cv-ask-footer-start { display: flex; align-items: center; gap: var(--cv-s2); }
  .cv-ask-footer-end {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--cv-s2);
    min-width: 0;
    margin-inline-start: auto;
  }
  .cv-ask-reply { padding: 0 var(--cv-s2) var(--cv-s2); }
  .cv-ask-stop {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 14px 0 10px;
    margin-inline-end: var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-pill);
    background: var(--cv-control);
    color: var(--cv-ink);
    font: var(--cv-weight-label) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .cv-ask-stop:last-child { margin-inline-end: 0; }
  .cv-ask-stop-mark { flex: none; width: 16px; height: 16px; fill: currentColor; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .cv-ask-stop:hover:not(:disabled) { background: var(--cv-control-hover); color: var(--cv-ink); } }
  .cv-ask-stop:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: 1px; }
  .cv-ask-stop:disabled { cursor: default; }

  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-rows) { display: grid; gap: var(--cv-s2); }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-row) {
    display: flex;
    align-items: center;
    gap: var(--cv-s3);
    width: 100%;
    min-height: 48px;
    box-sizing: border-box;
    padding: var(--cv-s3) var(--cv-s4);
    border: 0;
    border-radius: var(--cv-r-lg);
    background: var(--cv-ask-row);
    box-shadow: inset 0 0 0 1px var(--cv-control-edge);
    color: var(--cv-t1);
    cursor: pointer;
    font: var(--cv-weight-body) var(--cv-type-ui)/22px var(--cv-font);
    text-align: start;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), box-shadow var(--cv-dur-fast) var(--cv-ease-out);
  }
  :global(:is([data-conversation-pane], [data-ask-shell]) :is(.cv-ask-row.is-selected, .cv-ask-row:focus-visible)) { background: var(--cv-ask-row-selected); box-shadow: inset 0 0 0 1px var(--cv-ask-selected-edge); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-row:hover:not(:disabled)) { background: var(--cv-ask-row-selected); box-shadow: inset 0 0 0 1px var(--cv-ask-selected-edge); } }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-row:focus-visible) { outline: none; }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-row:disabled) { cursor: default; }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-key) {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    box-sizing: border-box;
    border-radius: var(--cv-r-sm);
    background: var(--cv-control-edge);
    color: var(--cv-t2);
    font: var(--cv-weight-label) var(--cv-type-control)/1 var(--cv-font);
  }
  :global(:is([data-conversation-pane], [data-ask-shell]) :is(.cv-ask-row.is-selected, .cv-ask-row:hover:not(:disabled), .cv-ask-row:focus-visible) .cv-ask-key) { background: var(--cv-accent); color: var(--cv-primary-ink); }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-key svg) { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-words) { display: grid; gap: 2px; flex: 1; min-width: 0; }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-label) { overflow-wrap: anywhere; color: var(--cv-ink); }
  :global(:is([data-conversation-pane], [data-ask-shell]) .cv-ask-sub) {
    color: var(--cv-narration-ink);
    font: var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
    overflow-wrap: anywhere;
  }
  @keyframes cv-ask-in { from { opacity: 0; transform: translateY(4px); } }
  @media (prefers-reduced-motion: reduce) { .cv-ask { animation: none; } }
  @media (max-width: 560px) {
    .cv-ask-body { padding-inline: var(--cv-s4); }
    .cv-ask-footer { padding-inline: var(--cv-s1) var(--cv-s3); }
  }
</style>
