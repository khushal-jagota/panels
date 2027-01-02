<script lang="ts" module>
  const paths = {
    check: "m3.5 8.5 3 3 6-7",
    close: "m4.5 4.5 7 7M11.5 4.5l-7 7",
    open: "M9.5 3h3.5v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4",
    plus: "M8 3.5v9M3.5 8h9",
    takeOut: "M9 4V2.5H2.5v11H9V12M6.5 8h7M11 5.5 13.5 8 11 10.5"
  };
  export type IconName = keyof typeof paths;
</script>

<script lang="ts">
  let { name, size = 16 }: { name: IconName; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true"><path d={paths[name]} /></svg>

<style>
  svg { flex:none; display:block; fill:none; stroke:currentColor; stroke-width:1.3; stroke-linecap:round; stroke-linejoin:round; }
</style>
