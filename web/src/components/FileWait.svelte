<script lang="ts">
  /** What stands in the place of a file until it is there: a shape for known content, then a ring,
   *  and a message with Try again if it fails. After a long wait the message comes too, while
   *  the load goes on, so a late file still appears. It lies over its positioned parent and never
   *  holds the file back. */
  import LoadingShape from "./LoadingShape.svelte";
  import type { Snippet } from "svelte";
  import type { TransitionConfig } from "svelte/transition";
  import { FILE_ANSWER_LIMIT_MS } from "../lib/fileWait";
  import { leave } from "../lib/motion/presence";
  import { token } from "../lib/pageMove/pageBody.svelte";

  let { name, load, waiting, failed = false, reason, onAgain, cover = true, fades = true, around = false, inButton = false, row = false, shape, children }: {
    name: string;
    /** Which load this is: the file's address and the attempt. A new one starts the wait again. */
    load: string;
    waiting: boolean;
    failed?: boolean;
    /** Why it failed, when that is known. */
    reason?: string;
    onAgain: () => void;
    /** Hide what is under it until the file is ready. */
    cover?: boolean;
    /** Fade out over the file once it is there. Without it, the file shows at once. */
    fades?: boolean;
    /** Turn the ring around a play button in the middle. */
    around?: boolean;
    /** It stands inside a button, which cannot hold another one. */
    inButton?: boolean;
    /** It lies over a player's one line: the ring around its play button, the message beside it. */
    row?: boolean;
    shape?: "image" | "video" | "page";
    /** What else can be done after a failure, such as a download. */
    children?: Snippet;
  } = $props();

  let ring = $state(false);
  let announced = $state(false);
  let late = $state(false);
  $effect(() => {
    load;
    if (!waiting) return;
    const delay = token("--skeleton-delay");
    const timers = [
      setTimeout(() => { announced = true; }, delay / 2),
      setTimeout(() => { ring = true; }, delay),
      setTimeout(() => { late = true; }, FILE_ANSWER_LIMIT_MS)
    ];
    return () => { timers.forEach(clearTimeout); ring = false; announced = false; late = false; };
  });
  const message = $derived(failed || late);

  function again(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    onAgain();
  }
  /** A file that comes on screen as a whole brings its own fade (ArtifactPreview). */
  function leaveWait(node: Element): TransitionConfig | (() => TransitionConfig) {
    return !fades || node.closest("[data-artifact-file-coming]") ? { duration: 0 } : leave(node, { to: { opacity: 0 }, timing: "move" });
  }
</script>

<span class="skeleton-status" role="status">{failed ? `${name} did not load` : late ? `No answer yet for ${name}` : waiting && announced ? `Loading ${name}` : ""}</span>
{#if waiting || failed}
  <span class="file-wait" class:row class:cover={cover || (row && message)} data-file-wait={failed ? "failed" : late ? "late" : "loading"} out:leaveWait>
    {#if message}
      <span class="message">
        <b>{!failed ? "No answer yet" : row ? "Did not load" : "This file did not load"}</b>
        <span class="reason">{!failed ? `${name} is still on its way, or the connection is lost.`
          : reason || `The connection was lost before ${name} arrived.`}</span>
        {#if inButton}
          <!-- The button around it opens the file large, where Try again is a button of its own. -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <span class="again file-wait-again" onclick={again}>Try again</span>
        {:else}<button type="button" class="again file-wait-again" onclick={again}>Try again</button>{/if}
        {#if failed}{@render children?.()}{/if}
      </span>
    {:else}
      {#if shape && (shape === "page" || !ring)}<LoadingShape {shape} />{/if}
      {#if ring}<span class="ring" class:around data-file-ring aria-hidden="true"></span>{/if}
    {/if}
  </span>
{/if}

<style>
  .file-wait { position:absolute; inset:0; z-index:1; display:grid; place-items:center; overflow:hidden; border-radius:inherit; pointer-events:none; container-type:size; }
  .cover { background:var(--file-wait-fill, var(--surface-1)); pointer-events:auto; }
  .file-wait > :global(.loading-shape) { position:absolute; inset:0; color:var(--file-wait-ink, var(--text-strong)); }
  .ring {
    position:relative;
    width:var(--file-ring-size); height:var(--file-ring-size); box-sizing:border-box; border-radius:var(--radius-pill);
    border:var(--border-strong) solid color-mix(in srgb, var(--file-wait-ink, var(--text-strong)) 22%, transparent);
    border-top-color:var(--file-wait-ink, var(--text-strong));
    animation:regular-staff-spin var(--motion-loop-spin) linear infinite, file-ring-in var(--timing-state-duration) var(--timing-ease);
  }
  .around, .row .ring { width:calc(var(--media-play-size) + var(--space-2)); height:calc(var(--media-play-size) + var(--space-2)); }
  @keyframes file-ring-in { from { opacity:0; } }
  .message { display:grid; justify-items:center; gap:var(--space-1); padding:var(--space-3); text-align:center; font-size:var(--type-body); font-weight:var(--weight-body); line-height:var(--leading-body); white-space:normal; overflow-wrap:anywhere; color:var(--file-wait-ink, var(--text-muted)); }
  .message b { font-weight:var(--weight-title); color:var(--file-wait-ink, var(--text-strong)); }
  .again {
    display:inline-flex; align-items:center; height:var(--button-height); margin-top:var(--space-2); padding:0 var(--button-pad-x); border:0; border-radius:var(--button-radius);
    background:var(--button-ghost-fill-hover); color:var(--file-wait-ink, var(--text-strong)); font-size:var(--type-button); font-weight:var(--weight-button); cursor:pointer; pointer-events:auto;
  }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .again:hover { background-image:var(--interaction-hover); } }
  .again:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--focus-offset); }
  .row { place-items:center start; }
  .row .ring { margin-inline-start:calc(var(--space-5) - var(--space-1)); }
  .row .message { display:flex; align-items:center; gap:var(--space-3); width:100%; box-sizing:border-box; padding:0 var(--space-5); }
  .row .message b { flex:1; min-width:0; overflow:hidden; text-align:start; text-overflow:ellipsis; white-space:nowrap; }
  .row .again { flex:none; margin-top:0; }
  .row .reason { display:none; }
  /* A small box has room for the line and the button. */
  @container (max-width: 260px) or (max-height: 150px) { .message { font-size:var(--type-small); } .reason { display:none; } }
  @media (prefers-reduced-motion: reduce) { .ring { animation:none; transform:rotate(35deg); } }
</style>
