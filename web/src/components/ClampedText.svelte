<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  interface Props extends HTMLAttributes<HTMLElement> {
    children: Snippet;
    lines?: number;
    contentKey?: unknown;
    class?: string;
    expanded?: boolean;
    canExpand?: boolean;
    clampEvenWhenItFits?: boolean;
    moreControl?: boolean;
    moreControlAttributes?: Record<string, string | boolean>;
  }

  let {
    children,
    lines = 3,
    contentKey = undefined,
    class: hostClass = "",
    expanded = $bindable(false),
    canExpand = $bindable(false),
    clampEvenWhenItFits = false,
    moreControl = true,
    moreControlAttributes = {},
    ...rest
  }: Props = $props();

  let element = $state<HTMLElement | null>(null);
  let clamped = $derived(!expanded && (canExpand || clampEvenWhenItFits));

  $effect(() => {
    const node = element;
    void contentKey;
    void lines;
    if (!node) return;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
      const maxHeight = Number.isFinite(lineHeight) ? lineHeight * lines : node.clientHeight;
      canExpand = node.scrollHeight > maxHeight + 1;
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    const frame = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  });
</script>

<div
  bind:this={element}
  class={hostClass ? `ticket-recap ${hostClass}` : "ticket-recap"}
  class:ticket-recap--clamped={clamped}
  style:--clamp-lines={lines}
  {...rest}
>{@render children()}</div>
{#if moreControl && canExpand}
  <button
    type="button"
    class="ticket-recap-more"
    {...moreControlAttributes}
    onclick={() => (expanded = !expanded)}
  >{expanded ? "Show less" : "Show more"}</button>
{/if}
