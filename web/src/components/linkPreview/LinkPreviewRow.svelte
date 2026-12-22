<script lang="ts">
  /** A link's preview as a row: a small object, its name and what it is. An image or a video shows
   *  its picture over one line of words. A part that is late has its place from the start. */
  import type { LinkRow } from "../../lib/linkPreview/describe";
  import type { LinkPicture } from "../../lib/linkPreview/reads";
  import LinkObject from "./LinkObject.svelte";
  import LinkSoundButton from "./LinkSoundButton.svelte";

  let { row, href, reading, picture = undefined }: {
    row: LinkRow;
    /** The file itself, for a sound or a video. */
    href: string;
    /** The read still runs. */
    reading: boolean;
    picture?: LinkPicture;
  } = $props();

  let wasReading = $state(false);
  $effect(() => { if (reading) wasReading = true; });
  let videoFailed = $state(false);
  const moves = $derived(row.picture === "video" && !videoFailed && !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
</script>

<div class="link-preview" class:has-picture={row.picture} class:is-gone={row.gone} class:arrives={wasReading}>
  {#if row.picture}
    <span class="picture" class:whole={picture?.whole}>
      {#if row.gone}<span class="small-object"><LinkObject object="gone" /></span>
      {:else if reading}<i class="waiting"></i>
      {:else if moves}<video src={href} poster={picture?.src} muted loop playsinline autoplay onerror={() => { videoFailed = true; }}></video>
      {:else if picture}<img src={picture.src} alt="" draggable="false" />
      {:else}<LinkObject object="image" />{/if}
    </span>
  {:else if row.object === "sound"}<LinkSoundButton {href} />
  {:else}<span class="small-object"><LinkObject object={row.object} /></span>{/if}
  <span class="words">
    {#if row.title === null}<b class="late"></b>{:else}<b>{row.title}</b>{/if}
    {#if row.path}
      <small class="path">{#if row.path.start}<span class="start">{row.path.start}</span>{/if}<span class="end">{row.path.end}</span></small>
    {:else}<small>{row.line}</small>{/if}
    {#if row.out}<span class="spoken">{row.out}</span>{/if}
  </span>
  {#if row.out}<svg class="out" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.5 10.5 10.75 5.25M6.25 5h4.75v4.75" /></svg>{/if}
</div>

<style>
  .link-preview { box-sizing: border-box; width: min(300px, calc(100vw - 16px)); color: var(--tone-secondary); font: var(--weight-small) var(--type-small)/18px var(--font-ui); letter-spacing: normal; text-align: start; }
  .link-preview:not(.has-picture) { display: flex; align-items: center; gap: var(--space-3); min-height: 64px; padding: 10px 14px 10px var(--space-3); }
  .small-object { flex: none; display: grid; place-items: center; width: 40px; height: 40px; }

  .words { flex: 1; min-width: 0; }
  b { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; color: var(--tone-strong); font-size: var(--type-body); font-weight: 500; line-height: 20px; }
  small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: inherit; }
  /* The end of a path says the most, so the start gives way first. */
  .path { display: flex; }
  .path span { overflow: hidden; text-overflow: ellipsis; }
  .start { flex: 0 1000 auto; min-width: 28px; }
  .end { flex: none; max-width: 100%; }
  .start + .end { max-width: calc(100% - 28px); }
  .out { flex: none; width: 16px; height: 16px; stroke: var(--tone-tertiary); stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
  /* The arrow says to the eye where a press goes. */
  .spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

  .has-picture { padding: var(--space-1); }
  .picture { position: relative; display: grid; place-items: center; height: 150px; border-radius: var(--radius-md); background: var(--popover-well); overflow: hidden; }
  .picture::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: var(--link-picture-edge); }
  .picture :is(img, video) { display: block; width: 100%; height: 100%; min-height: 0; object-fit: cover; object-position: 50% 0; }
  .whole { padding: 10px; }
  .whole :is(img, video) { width: auto; height: auto; max-width: 100%; max-height: 130px; border-radius: var(--radius-sm); }
  .has-picture .words { display: flex; align-items: baseline; gap: 10px; padding: var(--space-2) 10px 7px; }
  .has-picture b { flex: 1; -webkit-line-clamp: 1; line-clamp: 1; word-break: break-all; }
  .has-picture small { flex: none; }

  .late { width: 72%; height: 12px; margin: 4px 0; border-radius: var(--radius-sm); }
  .waiting { position: absolute; inset: 0; }
  .late, .waiting { background: linear-gradient(105deg, var(--link-object-soft) 25%, var(--popover-line) 48%, var(--link-object-soft) 71%) 0 0/230% 100%; animation: wait 1.8s ease-in-out infinite; }
  .arrives :is(b:not(.late), img, video) { animation: arrive var(--timing-state-duration) var(--timing-ease); }
  .is-gone .small-object { opacity: .6; }
  .is-gone b { color: var(--tone-secondary); }
  @keyframes wait { from { background-position: 100% 0; } to { background-position: -80% 0; } }
  @keyframes arrive { from { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .late, .waiting { animation: none; } }
</style>
