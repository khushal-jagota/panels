<script lang="ts">
  import { untrack } from "svelte";
  import { react, type AvatarMotion } from "../../lib/avatars/motion";
  import { travelingPicture } from "../../lib/packages/pictureFlight";
  import type { PackageLook } from "../../lib/packages/look";
  import { printScene } from "../../lib/sidebarScene";
  import { colourStep } from "../../lib/stage/seams";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";

  /* The scene and the character of the sidebar. `id` names the package for the travel between its
     card and its page. */
  let { id, kind, look, added = false }: { id: string; kind: "card" | "page"; look: PackageLook; added?: boolean } = $props();
  let drawn = $state(() => {});
  const isDrawn = new Promise<void>((done) => { drawn = done; });
  let motion: AvatarMotion | null = null;
  let was = untrack(() => added);
  $effect(() => { if (added && !was) react(motion); was = added; });
</script>

<span class="picture" data-package-picture={id} data-picture-kind={kind} data-avatar-gaze {@attach travelingPicture(untrack(() => id), untrack(() => kind), isDrawn)}
  style:--art-color={colourStep(look.colour, "light")} style:--art-deep={colourStep(look.colour, "deep")} style:--art-ink={colourStep(look.colour, "fill")} style:--paint={colourStep(look.colour, "lit")}>
  <span class="scene" use:printScene={{ character: look.avatar.character, shown: true }}></span>
  <FeltAvatar {look} size={200} role="hero" class="picture-character" onMotion={(next) => { motion = next; }} onPaint={(character) => { if (character) drawn(); }} />
</span>

<style>
  .picture { position:relative; display:block; height:var(--picture-height); container-type:size; overflow:hidden; border-radius:var(--page-card-radius); background:var(--surface-recessed); }
  .picture :global(.picture-character) { position:absolute; left:3cqh; bottom:-8cqh; width:98cqh; height:98cqh; }
  .scene { position:absolute; inset:0; overflow:hidden; --shadow:var(--stage-ground);
    --mist:color-mix(in srgb, var(--art-color) 76%, var(--tone-secondary));
    --honey:var(--mist); --coral:var(--mist); --gleam:var(--mist);
    --depth:color-mix(in srgb, var(--art-deep) 64%, var(--surface-recessed)); --dusk:var(--art-deep);
    --mid:var(--surface-raised);
    --ink:color-mix(in srgb, var(--art-ink) 65%, var(--tone-faint)); --aqua:var(--ink);
    --cream:color-mix(in srgb, var(--tone-primary) 70%, var(--art-color));
    background-color:color-mix(in srgb, var(--paint) 64%, transparent); }
  .scene :global(svg) { display:block; width:100%; height:100%; opacity:.9; }
  .scene::after { content:""; position:absolute; inset:0; background-image:url("../../lib/storybook/grain.png"); background-size:120px; opacity:.2; mix-blend-mode:soft-light; }
  .scene :global(:is(.drift, .plume)) { transition:transform var(--timing-move-duration) var(--timing-ease); }
  .scene :global(.plume) { transform:translateY(5px); }
  :global(.package-card:hover) .scene :global(.drift) { transform:translate(-9px, 2px); }
  :global(.package-card:hover) .scene :global(.plume) { transform:none; }
  @media (prefers-reduced-motion: reduce) { .scene :global(:is(.drift, .plume)) { transition:none; } }
</style>
