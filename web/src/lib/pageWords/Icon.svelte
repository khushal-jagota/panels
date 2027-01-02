<script lang="ts" module>
  import type { IconName } from "./contracts";

  const paths: Record<IconName, string> = {
    text: "M3.5 4h9M8 4v8.5",
    todo: "M3 3h10v10H3zM5.5 8l1.9 1.9 3.3-3.7",
    h1: "M3 3.5v9M8.5 3.5v9M3 8h5.5M11 7l2-1.3v6.8",
    h2: "M3 3.5v9M8 3.5v9M3 8h5M10.6 7.2c.3-2 3-1.8 2.8 0-.1 1.5-2.8 2.9-2.9 5.3h3",
    bullets: "M6.5 4h7M6.5 8h7M6.5 12h7M3 4h.01M3 8h.01M3 12h.01",
    numbers: "M6.5 4h7M6.5 8h7M6.5 12h7M2.6 3.3l.9-.5V6M2.4 9.8c.8-.9 1.7-.1 1.1.7l-1.1 1.6h1.5",
    list: "M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6",
    page: "M4.5 2.5h5l3 3v8h-8zM9.5 2.5v3h3",
    file: "M11.5 7.5 7.4 11.6a2.1 2.1 0 0 1-3-3l5-5a1.4 1.4 0 0 1 2 2l-4.8 4.8a.6.6 0 0 1-.9-.9l4.3-4.3",
    table: "M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M8 3.5v9",
    quote: "M3 4v8M6 5h7M6 8h7M6 11h4",
    code: "M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3",
    line: "M2.5 8h11",
    bold: "M5 3.5h3.5a2.2 2.2 0 0 1 0 4.5H5zM5 8h4a2.3 2.3 0 0 1 0 4.6H5z",
    italic: "M7 3.5h4M5 12.5h4M9.2 3.5l-2.4 9",
    strike: "M3 8h10M10.8 5.2C10.3 3 5.5 3 5.5 5.6c0 1 .8 1.7 2 2.1M5.2 10.6c.5 2.6 5.7 2.6 5.7-.2 0-.5-.2-1-.5-1.3",
    plus: "M8 3.5v9M3.5 8h9",
    grip: "M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01",
    copy: "M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2",
    bin: "M3.5 4.5h9M6.5 4.5v-1.5h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5",
    side: "M2.5 3.5h11v9h-11zM6 3.5v9",
    more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
    check: "m3.5 8.5 3 3 6-7",
    close: "m4.5 4.5 7 7M11.5 4.5l-7 7"
  };
</script>

<script lang="ts">
  let { name, size = 16 }: { name: IconName; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true"><path d={paths[name]} stroke-width={name === "more" || name === "grip" ? 2 : 1.3} /></svg>

<style>
  svg { flex:none; display:block; fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; }
</style>
