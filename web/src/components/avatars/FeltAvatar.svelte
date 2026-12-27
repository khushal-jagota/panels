<script lang="ts">
  import type { Avatar, AvatarCharacter } from "../../../../server/managers/logic/avatar";
  import { createQuery } from "@tanstack/svelte-query";
  import { onDestroy } from "svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { shownAvatar, type AvatarOwner } from "../../lib/avatars/avatars.svelte";
  import { feltLook, loadFelt, movingCanvasPixels, TILT_ROOM, type AvatarRole, type FeltLook } from "../../lib/avatars/felt";
  import { characterTone } from "../../lib/avatars/tone";
  import { changeLook, registerAvatar, releaseAvatar, type AvatarMotion } from "../../lib/avatars/motion";

  let { owner, look: given, size, role, markStep, class: className = "", changeMode = "quiet", onMotion, onPaint }: {
    owner?: AvatarOwner;
    /** The look of a character that belongs to nobody here, such as the one of a package. */
    look?: { avatar: Avatar; colour: string; black_and_white?: boolean };
    size: number;
    role: AvatarRole;
    markStep?: FeltLook["markStep"];
    class?: string;
    changeMode?: "draft" | "restore" | "quiet";
    onPaint?: (character: AvatarCharacter | undefined) => void;
    onMotion?: (motion: AvatarMotion) => void;
  } = $props();

  const source = createQuery(() => ({ ...queries.avatars(), enabled: owner !== undefined }));
  let shown = $derived(owner ? shownAvatar(source.data, owner) : given);
  let canvas = $state<HTMLCanvasElement>();
  let motion: AvatarMotion | null = null;
  let latest: FeltLook | null = null;

  $effect(() => {
    if (!shown || !canvas) return;
    const character = shown.avatar.character;
    const look = { ...feltLook(shown.avatar, shown.colour, shown.black_and_white), markStep, tone: characterTone() }, el = canvas, mode = changeMode, pixels = size;
    latest = look;
    loadFelt(look.character).then(() => {
      if (latest !== look || !el.isConnected) return;
      if (!motion) { motion = registerAvatar(el, pixels, role, look); onMotion?.(motion); }
      else { motion.px = pixels; changeLook(motion, look, mode); }
      onPaint?.(character);
    }, () => undefined);
  });
  onDestroy(() => { if (motion) releaseAvatar(motion); onPaint?.(undefined); });
</script>

<span class={["felt-avatar", className]} style:--felt-size={`${size}px`} style:--tilt-room={TILT_ROOM} aria-hidden="true"><canvas bind:this={canvas} data-felt={role} width={movingCanvasPixels(size)} height={movingCanvasPixels(size)}></canvas></span>

<style>
  .felt-avatar { position:relative; display:block; flex:none; width:var(--felt-size); height:var(--felt-size); }
  canvas { position:absolute; inset:calc((1 - var(--tilt-room)) * 50%); width:calc(var(--tilt-room) * 100%); height:calc(var(--tilt-room) * 100%); }
</style>
