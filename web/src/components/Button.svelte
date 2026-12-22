<script lang="ts">
  import type { Snippet } from "svelte";

  type Variant = "primary" | "secondary" | "outline" | "ghost";
  type LegacyVariant = "quiet" | "pill";
  const legacy: Record<LegacyVariant, Variant> = { quiet: "secondary", pill: "ghost" };

  let {
    variant = "secondary",
    href,
    disabled = false,
    onclick,
    class: extraClass = "",
    children,
    ...rest
  }: {
    variant?: Variant | LegacyVariant;
    href?: string;
    disabled?: boolean;
    onclick?: (event: MouseEvent) => void;
    class?: string;
    children?: Snippet;
    [key: string]: unknown;
  } = $props();

  let resolved = $derived<Variant>(variant in legacy ? legacy[variant as LegacyVariant] : (variant as Variant));
  let buttonClass = $derived(
    `button button--${resolved}${extraClass ? ` ${extraClass}` : ""}`
  );
</script>

{#if href !== undefined}
  <a class={buttonClass} {href} {onclick} {...rest}>{@render children?.()}</a>
{:else}
  <button type="button" class={buttonClass} {disabled} {onclick} {...rest}>
    {@render children?.()}
  </button>
{/if}
