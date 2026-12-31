<script lang="ts">
  let { levels }: { levels: readonly number[] | undefined } = $props();

  const COUNT = 24;
  const WIDTH = 2;
  const STEP = 5;
  const TALLEST = 22;
  const EASE_MS = 90;
  const DRAW_MS = 30;
  const HEIGHT = 24;

  let canvas: HTMLCanvasElement;
  // One picture for all bars. A bar of its own for each level draws half a core's worth while a person speaks.
  let shown = Array<number>(COUNT).fill(0);

  $effect(() => {
    const recent = (levels ?? []).slice(-COUNT);
    const next = [...Array<number>(COUNT - recent.length).fill(0), ...recent];
    const from = shown;
    const context = canvas.getContext("2d")!;
    const scale = devicePixelRatio;
    const width = Math.round(COUNT * STEP * scale);
    const height = Math.round(HEIGHT * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const color = getComputedStyle(canvas).color;
    const length = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : EASE_MS;
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout>;
    const draw = () => {
      const part = length ? Math.min(1, (performance.now() - start) / length) : 1;
      shown = next.map((level, index) => from[index] + (level - from[index]) * part);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, COUNT * STEP, HEIGHT);
      context.fillStyle = color;
      context.beginPath();
      shown.forEach((level, index) => {
        const tall = Math.max(WIDTH, level * TALLEST);
        context.roundRect(index * STEP, (HEIGHT - tall) / 2, WIDTH, tall, WIDTH / 2);
      });
      context.fill();
      if (part < 1) timer = setTimeout(draw, DRAW_MS);
    };
    draw();
    return () => clearTimeout(timer);
  });
</script>

<span class="chat-voice-bars" aria-hidden="true"><canvas bind:this={canvas}></canvas></span>

<style>
  .chat-voice-bars {
    flex: 1;
    min-width: 0;
    height: 24px;
    overflow: hidden;
    color: var(--cv-t2);
  }
  canvas {
    display: block;
    width: 120px;
    height: 24px;
  }
</style>
