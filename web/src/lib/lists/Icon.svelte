<script lang="ts" module>
  const paths = {
    again: "M12.8 6.5A5 5 0 0 0 3.6 5.4M3.4 2.9v2.7h2.7M3.2 9.5a5 5 0 0 0 9.2 1.1M12.6 13.1v-2.7H9.9",
    bell: "M8 2.8a3.6 3.6 0 0 1 3.6 3.6c0 3 1.2 4 1.2 4H3.2s1.2-1 1.2-4A3.6 3.6 0 0 1 8 2.8zM6.8 12.8a1.3 1.3 0 0 0 2.4 0",
    bin: "M3.5 4.5h9M6.5 4.5v-1.5h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5",
    check: "m3.5 8.5 3 3 6-7",
    checkbox: "M3 3h10v10H3zM5.5 8l1.9 1.9 3.3-3.7",
    choice: "M8 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM6 7.4l2 1.9 2-1.9",
    close: "m4.5 4.5 7 7M11.5 4.5l-7 7",
    copy: "M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2",
    date: "M3 4h10v9H3zM3 7h10M5.8 2.5V5M10.2 2.5V5",
    down: "m4 6 4 4 4-4",
    everywhere: "M4.5 2.5h5l3 3v8h-8zM9.5 2.5v3h3",
    fields: "M2.5 3.5h11v9h-11zM6.2 3.5v9M9.8 3.5v9",
    filter: "M2.5 4h11M4.7 8h6.6M6.8 12h2.4",
    hidden: "M2.5 9s2 2.7 5.5 2.7S13.5 9 13.5 9M4.6 11l-1 1.8M11.4 11l1 1.8M8 11.7v2",
    link: "M6.8 9.2a2.2 2.2 0 0 0 3.2.1l2-2a2.2 2.2 0 0 0-3.2-3.1l-.7.7M9.2 6.8A2.2 2.2 0 0 0 6 6.7l-2 2a2.2 2.2 0 0 0 3.2 3.1l.7-.7",
    list: "M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6",
    mail: "M2.5 4h11v8h-11zM2.8 4.3 8 8.6l5.2-4.3",
    money: "M11.5 4.3A4.3 4.3 0 1 0 11.5 11.7M3 7h5.5M3 9h5",
    more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
    number: "M6.5 3 5 13M11 3 9.5 13M3.5 6.2h9.5M3 9.8h9.5",
    open: "M9.5 3h3.5v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4",
    phone: "M5.6 2.8 3.4 3.6c-.3 4.7 4.3 9.3 9 9l.8-2.2-2.7-1.7-1.3 1.1a6.5 6.5 0 0 1-2.9-2.9l1.1-1.3z",
    plus: "M8 3.5v9M3.5 8h9",
    shown: "M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8zM8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6",
    sortDown: "M8 3.5v9M4.5 9 8 12.5 11.5 9",
    sortUp: "M8 12.5v-9M4.5 7 8 3.5 11.5 7",
    takeOut: "M9 4V2.5H2.5v11H9V12M6.5 8h7M11 5.5 13.5 8 11 10.5",
    text: "M3.5 4h9M8 4v8.5"
  };
  export type IconName = keyof typeof paths;
</script>

<script lang="ts">
  let { name, size = 16, says }: {
    name: IconName;
    size?: number;
    /** For a screen reader, if no words beside it say the same. */
    says?: string;
  } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 16 16" aria-hidden={!says} role={says ? "img" : undefined} aria-label={says}><path d={paths[name]} stroke-width={name === "more" ? 2 : 1.3} /></svg>

<style>
  svg { flex:none; display:block; fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; }
</style>
