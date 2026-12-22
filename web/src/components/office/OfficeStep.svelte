<script lang="ts">
  /** One step in the office: its words, its content and its buttons. The primary button is the main one. */
  import { onDestroy, onMount, type Snippet } from "svelte";
  import type { TransitionConfig } from "svelte/transition";
  import { MAKE_ROOM_MS, timingProgress } from "../../lib/motion/timings";
  import { useOffice } from "./context";
  import { fadesWhileMore } from "./fadesWhileMore";
  import { stepsBack } from "./stepBack";

  let { name, title, lead, wide = false, onback, children, buttons, after }: {
    /** Names the step for tests: `data-step`. */
    name: string;
    title: string;
    lead?: string | Snippet;
    /** For cards and lists, which need more room than the wall has in a small window. */
    wide?: boolean;
    /** Shows Back. Leave it out while the step cannot go back. */
    onback?: () => void;
    children?: Snippet;
    buttons?: Snippet;
    /** Stands under the buttons, for a line that waits and the help for it. */
    after?: Snippet;
  } = $props();

  const office = useOffice();
  const heading = $props.id();
  let section: HTMLElement, h1: HTMLElement;

  $effect(() => { office.back = onback; office.backOf = heading; });
  onDestroy(() => { if (office.backOf === heading) office.back = undefined; });
  onMount(() => {
    h1.focus({ preventScroll: true });
    // Svelte asks for the motion of this step in the same task.
    setTimeout(() => { office.opened = true; });
  });

  const STEP_PX = 24;
  /** The old step leaves first, so two titles never show on the same line. */
  function slide(_: Element, { leaves }: { leaves: boolean }): TransitionConfig {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || (!leaves && !office.opened)) return { duration: 0 };
    const x = STEP_PX * (leaves === stepsBack() ? 1 : -1);
    return { ...timingProgress(leaves ? "state" : "move"), delay: leaves ? 0 : MAKE_ROOM_MS,
      css: (shown, away) => `opacity:${shown};transform:translateX(${away * x}px)` };
  }

  function enter(event: KeyboardEvent): void {
    // A key still held from the page before must not press this one.
    if (event.key !== "Enter" || event.repeat || event.defaultPrevented || event.isComposing || section.inert) return;
    if (event.target !== document.body && event.target !== h1) return;
    const main = section.querySelector<HTMLElement>(".button--primary:not(:disabled)");
    if (!main) return;
    event.preventDefault();
    main.click();
  }
</script>

<svelte:window onkeydown={enter} />

<section class="step" class:wide bind:this={section} aria-labelledby={heading} data-step={name} in:slide|global={{ leaves: false }} out:slide|global={{ leaves: true }} onoutrostart={() => section.setAttribute("aria-hidden", "true")} onintrostart={() => section.removeAttribute("aria-hidden")}>
  <h1 id={heading} tabindex="-1" bind:this={h1}>{title}</h1>
  {#if lead}<p class="lead">{#if typeof lead === "string"}{lead}{:else}{@render lead()}{/if}</p>{/if}
  {#if children}<div class="content" use:fadesWhileMore>{@render children()}</div>{/if}
  {#if buttons}<div class="buttons">{@render buttons()}</div>{/if}
  {#if after}<div class="after">{@render after()}</div>{/if}
</section>

<style>
  .step { position: absolute; left: var(--office-left); top: var(--office-top); display: flex; flex-direction: column; width: max(290px, var(--words)); max-height: calc(100% - var(--office-top) - var(--space-4)); }
  .step.wide { width: max(420px, var(--words)); }
  h1 { flex: none; max-width: var(--words); margin: 0; outline: none; color: var(--tone-strong); font-size: clamp(28px, 3.1vw, 46px); font-weight: 700; line-height: 1.08; letter-spacing: -.035em; text-wrap: balance; }
  .lead { flex: none; max-width: min(440px, var(--words)); margin: var(--space-3) 0 0; color: var(--tone-secondary); font-size: 17px; line-height: 25px; text-wrap: pretty; overflow-wrap: anywhere; }
  /* The room on each side keeps focus rings inside the part that scrolls. */
  .content { flex: 0 1 auto; min-height: 0; max-width: 500px; margin: 20px -6px 0; padding: 6px; overflow: hidden auto; scrollbar-width: none; }
  .content:global(.has-more) { --fade: min(150px, 42%); mask-image: linear-gradient(#000 calc(100% - var(--fade)), transparent); }
  .content:empty { display: none; }
  .buttons { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin-top: 16px; }
  .lead + .buttons, h1 + .buttons { margin-top: 26px; }
  .after { flex: 0 1 auto; min-height: 0; margin-top: var(--space-2); overflow: hidden auto; scrollbar-width: none; }
  .buttons :global(.office-link) { margin: 0 0 0 6px; }
  .buttons :global(.button) { height: 38px; padding: 0 18px; }
  @container (max-height: 780px) {
    h1 { font-size: 32px; }
    .lead { margin-top: var(--space-2); font-size: 15px; line-height: 22px; }
    .content { margin-top: 12px; }
    .buttons { margin-top: 10px; }
  }
  @container (max-width: 899px) { .step, .step.wide { width: var(--words); } }
</style>
