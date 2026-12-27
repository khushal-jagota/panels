<script lang="ts">
  import type { CardItem } from "../../lib/conversation/messageParts";
  import { markdownLinkAttributes } from "../../lib/markdownPipeline";

  let { card }: { card: CardItem } = $props();
</script>

<article class="message-card" class:opens={card.open !== null} data-message-card={card.icon}
  data-conversation-piece={card.fileName === null ? undefined : "file"} data-conversation-file-name={card.fileName ?? undefined}>
  <span class="message-card-icon" aria-hidden="true">
    <svg viewBox="0 0 20 20">
      {#if card.icon === "web"}<circle cx="10" cy="10" r="7.25" /><path d="M2.75 10h14.5M10 2.75c4.5 4.5 4.5 10 0 14.5-4.5-4.5-4.5-10 0-14.5Z" />
      {:else if card.icon === "page"}<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2" /><path d="M2.75 7.5h14.5" />
      {:else}<path d="M5.5 2.75h6l3.75 3.75v10a.75.75 0 0 1-.75.75H5.5a.75.75 0 0 1-.75-.75V3.5a.75.75 0 0 1 .75-.75Z" /><path d="M11.25 2.75V6.5h4" /><path d="M7.5 10.25h5M7.5 13h3.5" />{/if}
    </svg>
  </span>
  <span class="message-card-identity">
    {#if card.open !== null}
      <a class="message-card-title message-card-open" href={card.open} title={card.title} data-message-card-open {...markdownLinkAttributes(card.open)}>{card.title}</a>
    {:else}<span class="message-card-title" title={card.title}>{card.title}</span>{/if}
    <span class="message-card-detail" data-conversation-file-meta>{card.detail}</span>
  </span>
  {#if card.download}
    <a class="message-card-download" href={card.download.href} download={card.download.fileName} title="Download"
      aria-label={`Download ${card.download.fileName}`} data-conversation-file-download>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.75v7.5M4.75 7.25 8 10.5l3.25-3.25M3 13.25h10" /></svg>
    </a>
  {/if}
</article>

<style>
  .message-card {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--cv-s3);
    width: var(--msg-card-w);
    max-width: 100%;
    box-sizing: border-box;
    padding: 12px 8px 12px 12px;
    border: 1px solid var(--cv-surface-edge, #2a2a2a);
    border-radius: var(--cv-surface-radius, 20px);
    background: var(--cv-surface, #1c1c1c);
    font-family: var(--cv-font);
    line-height: 20px;
  }
  .message-card-icon { flex: none; display: grid; place-items: center; width: 32px; height: 32px; color: var(--cv-quiet-ink, #bdbdbd); }
  .message-card svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .message-card-icon svg { width: 20px; height: 20px; }
  .message-card-identity { flex: 1; min-width: 0; display: grid; }
  .message-card-title, .message-card-detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .message-card-title {
    color: var(--cv-ink, #ececec);
    font-size: var(--cv-type-heading);
    font-weight: var(--cv-weight-label);
    text-decoration: none;
  }
  .message-card-detail { color: var(--cv-t3); font-size: var(--cv-type-control); font-variant-numeric: tabular-nums; }
  /* The link covers the whole card, and Download stands over it. */
  .message-card-open::after { content: ""; position: absolute; inset: -1px; border-radius: var(--cv-surface-radius, 20px); }
  .message-card-open:focus { outline: 0; }
  .message-card-open:focus-visible::after, .message-card-download:focus-visible {
    outline: var(--cv-focus-width) solid var(--cv-accent);
    outline-offset: var(--cv-focus-offset);
  }
  .message-card-download {
    flex: none;
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 999px;
    color: var(--cv-quiet-ink, #bdbdbd);
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) {
    .message-card.opens:has(.message-card-open:hover) { background-image: var(--interaction-hover); }
    .message-card-download:hover { background: var(--cv-control); color: var(--cv-ink, #ececec); }
  }
  @media (prefers-reduced-motion: reduce) { .message-card-download { transition: none; } }
</style>
