<script module lang="ts">
  const SPOTS = [
    { size: 200, dye: "colour-gold" },
    { size: 170, dye: "colour-gold" },
    { size: 180, dye: "colour-6" },
    { size: 250, dye: "colour-10" },
    { size: 210, dye: "colour-5" },
  ];

  type Rgb = readonly [number, number, number];
  const DARK_GRAIN = [[30, 0, 10], .24, 2.8, 150, 3, .14] as const;
  const LIGHT_GRAIN = [[255, 240, 230], .16, 4, 210, 9, 0] as const;

  const grains = new Map<string, string>();
  const grainPending = new Map<string, Promise<string>>();

  function grainKey(rgb: Rgb, alpha: number, power: number, size: number, seed: number, fibres = 0): string {
    return JSON.stringify([rgb, alpha, power, size, seed, fibres]);
  }

  function encodeCanvas(canvas: HTMLCanvasElement): Promise<string> {
    if (typeof canvas.toBlob === "function" && typeof URL.createObjectURL === "function") {
      return new Promise((resolve) => {
        canvas.toBlob((blob) => {
          resolve(blob ? `url(${URL.createObjectURL(blob)})` : "none");
        });
      });
    }
    return Promise.resolve(`url(${canvas.toDataURL()})`);
  }

  function grain(rgb: Rgb, alpha: number, power: number, size: number, seed: number, fibres = 0): Promise<string> {
    const key = grainKey(rgb, alpha, power, size, seed, fibres);
    const cached = grains.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const inFlight = grainPending.get(key);
    if (inFlight) return inFlight;

    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) {
      grains.set(key, "none");
      return Promise.resolve("none");
    }
    const image = context.createImageData(size, size);
    const { data } = image;
    const [r, g, b] = rgb;
    const scale = alpha * 255;
    let state = seed;
    const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
    for (let offset = 0, total = size * size * 4; offset < total; offset += 4) {
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = Math.pow(random(), power) * scale;
    }
    context.putImageData(image, 0, 0);
    if (fibres) {
      context.globalAlpha = fibres;
      context.strokeStyle = `rgb(${r},${g},${b})`;
      context.lineWidth = .6;
      for (let index = 0; index < size * 1.2; index++) {
        const x = random() * size, y = random() * size, angle = random() * Math.PI, length = 3 + random() * 9;
        context.beginPath();
        context.moveTo(x, y);
        context.quadraticCurveTo(x + Math.cos(angle + .6) * length * .6, y + Math.sin(angle + .6) * length * .6, x + Math.cos(angle) * length, y + Math.sin(angle) * length);
        context.stroke();
      }
    }
    const promise = encodeCanvas(canvas).then((url) => {
      grains.set(key, url);
      grainPending.delete(key);
      return url;
    });
    grainPending.set(key, promise);
    return promise;
  }

  function scheduleGrain(task: () => void): () => void {
    if (typeof globalThis.requestIdleCallback === "function") {
      const id = globalThis.requestIdleCallback(task);
      return () => globalThis.cancelIdleCallback(id);
    }
    const id = setTimeout(task, 0);
    return () => clearTimeout(id);
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";

  import type { AvatarsResponse } from "../../../server/managers/contracts";
  import { feltLook, loadFelt, movingCanvasPixels } from "../lib/avatars/felt";
  import { characterTone } from "../lib/avatars/tone";
  import { followPointer, registerAvatar, releaseAvatar } from "../lib/avatars/motion";
  import { fitPortrait, placeSquare, squarePortrait } from "../lib/review/finalSquare";

  let { avatars, finalPage }: {
    avatars: AvatarsResponse | undefined;
    finalPage: HTMLElement | null;
  } = $props();

  // Draw once per visit, even if the portrait roster arrives later or refreshes.
  const spot = Math.floor(Math.random() * SPOTS.length);
  const portraitDraw = Math.random();
  const place = SPOTS[spot];
  const pixels = movingCanvasPixels(place.size);
  let square = $state<HTMLElement | null>(null);
  let canvas: HTMLCanvasElement;
  const drawn = $derived(avatars && squarePortrait(avatars, portraitDraw));
  const portrait = $derived(drawn && { ...feltLook(drawn.avatar, place.dye, drawn.black_and_white), tone: characterTone() });

  $effect(() => {
    if (square && finalPage) return placeSquare(square, finalPage, spot, place.size);
  });

  $effect(() => {
    const look = portrait;
    if (!look) return;
    const panel = canvas.closest<HTMLElement>(".board-workspace-right")!;
    let active = true;
    let cleanup: (() => void) | undefined;
    loadFelt(look.character).then(() => {
      if (!active) return;
      const hero = registerAvatar(canvas, place.size, "hero", look);
      fitPortrait(canvas);
      const stop = followPointer(hero, panel);
      cleanup = () => { stop(); releaseAvatar(hero); };
    }, () => {});
    return () => { active = false; cleanup?.(); };
  });

  onMount(() => {
    const el = square;
    if (!el) return;
    const darkKey = grainKey(...DARK_GRAIN);
    const lightKey = grainKey(...LIGHT_GRAIN);
    const cachedDark = grains.get(darkKey);
    const cachedLight = grains.get(lightKey);
    if (cachedDark !== undefined && cachedLight !== undefined) {
      el.style.setProperty("--final-square-grain-dark", cachedDark);
      el.style.setProperty("--final-square-grain-light", cachedLight);
      return;
    }
    let active = true;
    const cancel = scheduleGrain(() => {
      if (!active) return;
      void Promise.all([grain(...DARK_GRAIN), grain(...LIGHT_GRAIN)]).then(([dark, light]) => {
        if (!active) return;
        el.style.setProperty("--final-square-grain-dark", dark);
        el.style.setProperty("--final-square-grain-light", light);
      });
    });
    return () => { active = false; cancel(); };
  });
</script>

<i class="final-square" aria-hidden="true" data-final-square={spot + 1} bind:this={square}
  style:--final-square-colour={`var(--final-square-${spot + 1})`}>
  <canvas bind:this={canvas} width={pixels} height={pixels}></canvas>
</i>

<style>
  canvas { position:absolute; height:auto; }
  .final-square { position:absolute; overflow:hidden; visibility:hidden; pointer-events:none; border-radius:2px;
    background-color:var(--final-square-colour); background-image:var(--final-square-grain-dark, none), var(--final-square-grain-light, none); background-size:150px, 210px;
    box-shadow:inset 0 0 0 1px rgb(0 0 0 / 6%), 0 14px 26px -18px rgb(0 0 0 / 90%); }
</style>
