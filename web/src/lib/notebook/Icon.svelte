<script lang="ts" module>
  const PATHS = {
    page: "M4.5 2.5h5l3 3v8h-8zM9.5 2.5v3h3",
    list: "M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6",
    plus: "M8 3.5v9M3.5 8h9",
    find: "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3l3.2 3.2",
    chevron: "m6 4 4 4-4 4",
    check: "m3.5 8.5 3 3 6-7",
    bin: "M3.5 4.5h9M6.5 4.5v-1.5h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5",
    tag: "M2.8 7.6V3.4a.6.6 0 0 1 .6-.6h4.2l5.4 5.4a.9.9 0 0 1 0 1.3L9.5 13a.9.9 0 0 1-1.3 0zM5.6 5.6h.01",
    person: "M8 7.6a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM3.4 13.2a4.6 4.6 0 0 1 9.2 0",
    building: "M3.5 13.2V3.3a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5v9.9M9.5 6.8H12a.5.5 0 0 1 .5.5v5.9M2.3 13.2h11.4M5.6 5.4h1.8M5.6 7.9h1.8M5.6 10.4h1.8",
    film: "M2.5 3.5h11v9h-11zM5 3.5v9M11 3.5v9M2.5 6.5H5M2.5 9.5H5M11 6.5h2.5M11 9.5h2.5",
    book: "M8 4.4C6.6 3.4 4.8 3.1 2.6 3.2v8.9c2.2-.1 4 .2 5.4 1.2 1.4-1 3.2-1.3 5.4-1.2V3.2C11.2 3.1 9.4 3.4 8 4.4zM8 4.4v8.9",
    home: "M2.6 7.6 8 2.9l5.4 4.7M4 6.6v6.5h8V6.6M6.7 13.1V9.6h2.6v3.5",
    bulb: "M6 11.2c0-1.4-1.9-2.1-1.9-4.6a3.9 3.9 0 0 1 7.8 0c0 2.5-1.9 3.2-1.9 4.6zM6.5 13.4h3",
    cup: "M3 5h8v4.6a2.6 2.6 0 0 1-2.6 2.6H5.6A2.6 2.6 0 0 1 3 9.6zM11 6.2h1a1.7 1.7 0 0 1 0 3.4h-1M5.6 2.4v.9M8.4 2.4v.9",
    bag: "M3.4 5.4h9.2l.6 7.8H2.8zM5.7 7.2V4.7a2.3 2.3 0 0 1 4.6 0v2.5",
    plane: "M13.5 2.5 7 9M13.5 2.5 9.4 13.4 7 9 2.6 6.6z",
    pin: "M8 13.6c2.9-2.9 4.3-5.1 4.3-6.9a4.3 4.3 0 0 0-8.6 0c0 1.8 1.4 4 4.3 6.9zM8 8.2a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
    box: "M8 2.4l5.2 2.7v5.8L8 13.6l-5.2-2.7V5.1zM2.8 5.1 8 7.9l5.2-2.8M8 7.9v5.7",
    star: "M8 2.6l1.7 3.4 3.7.5-2.7 2.6.7 3.7L8 11l-3.4 1.8.7-3.7-2.7-2.6 3.7-.5z",
    heart: "M8 13.1C4.6 10.7 2.6 8.8 2.6 6.5a2.8 2.8 0 0 1 5.4-1 2.8 2.8 0 0 1 5.4 1c0 2.3-2 4.2-5.4 6.6z",
    flag: "M4 13.6V2.8M4 3.4h8.4L10.6 6l1.8 2.7H4",
    music: "M6 11.6V3.9l6.5-1.3v7.7M6 11.6a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 0 1 3.4 0zM12.5 10.3a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 0 1 3.4 0z",
    camera: "M2.5 5.2h2.6l1-1.7h3.8l1 1.7h2.6v7.3h-11zM8 10.7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    key: "M5.4 13a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM7.3 8.6l5.4-5.4M10.4 5.5l1.9 1.9",
    people: "M6.1 7.7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2.3 12.5a3.8 3.8 0 0 1 7.6 0M10.2 3.9a2 2 0 0 1 0 3.7M11.5 9a3.8 3.8 0 0 1 2.2 3.5",
  };
  export type IconName = keyof typeof PATHS;
</script>

<script lang="ts">
  /* Also the icons of labels. A label keeps the name of its icon, and a name from a newer home shows the tag. */
  let { name, size = 15 }: { name: string; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={PATHS[name as IconName] ?? PATHS.tag} /></svg>

<style>svg { flex:none; display:block; }</style>
