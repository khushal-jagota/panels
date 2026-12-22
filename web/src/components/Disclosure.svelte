<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  /**
   * A refresh recomputes defaultOpen, so a fold still reading it would shut under the reader
   * after their toggle.
   */
  import type { Snippet } from "svelte";

  let {
    variant = "content",
    defaultOpen = false,
    class: extraClass = "",
    title,
    summary,
    chevron = "trailing",
    onReaderToggle,
    lazy = false,
    children,
    ...rest
  }: {
    variant?: string;
    defaultOpen?: boolean;
    class?: string;
    title?: string;
    summary?: Snippet;
    chevron?: "trailing" | "leading" | "none";
    onReaderToggle?: (open: boolean) => void;
    lazy?: boolean;
    children?: Snippet;
    [key: string]: unknown;
  } = $props();

  let element = $state<HTMLDetailsElement | null>(null);
  /** Read the open state only once: the attribute must not be rewritten when the data moves. */
  // svelte-ignore state_referenced_locally
  const openAtFirstPaint = defaultOpen;
  // svelte-ignore state_referenced_locally
  let bodyOpen = $state(defaultOpen);
  // svelte-ignore state_referenced_locally
  let setFromData = defaultOpen;
  /** Not `$state`: the effect below must not run again because it changed. */
  let readerOwnsIt = false;

  $effect(() => {
    const wanted = defaultOpen;
    if (readerOwnsIt || !element) return;
    setFromData = wanted;
    element.open = wanted;
    bodyOpen = wanted;
  });

  function toggled(): void {
    if (!element) return;
    bodyOpen = element.open;
    if (!readerOwnsIt) {
      // Writing details.open also fires the toggle event, so a programmatic open must be told
      // apart from a reader's toggle.
      if (element.open === setFromData) return;
      readerOwnsIt = true;
    }
    onReaderToggle?.(element.open);
  }
</script>

<details
  bind:this={element}
  class={`disclosure disclosure--${variant}${extraClass ? ` ${extraClass}` : ""}`}
  open={openAtFirstPaint}
  ontoggle={toggled}
  {...rest}
>
  <summary class="disclosure-summary">
    {#if chevron === "leading"}
      <span class="disclosure-chev" aria-hidden="true"></span>
    {/if}
    {#if summary}
      {@render summary()}
    {:else}
      <span class="disclosure-title">{linkLabels(title ?? "")}</span>
    {/if}
    {#if chevron === "trailing"}
      <span class="disclosure-chev" aria-hidden="true"></span>
    {/if}
  </summary>
  <div class="disclosure-body">
    {#if !lazy || bodyOpen}{@render children?.()}{/if}
  </div>
</details>
