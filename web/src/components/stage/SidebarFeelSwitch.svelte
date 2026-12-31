<script lang="ts">
  import { chooseSidebarFeel, sidebarFeel, SIDEBAR_FEELS, type SidebarFeel } from "../../lib/stage/sidebarFeel.svelte";
</script>

<div class="feel-switch" role="group" aria-label="Sidebar button version">
  {#each Object.entries(SIDEBAR_FEELS) as [feel, name] (feel)}
    <button type="button" aria-pressed={sidebarFeel.current === feel} data-feel-choice={feel} onclick={() => chooseSidebarFeel(feel as SidebarFeel)}>{name}</button>
  {/each}
</div>

<style>
  .feel-switch { position:fixed; z-index:2000; top:14px; left:50%; transform:translateX(-50%); display:flex; gap:2px; padding:3px; border-radius:var(--radius-pill); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  button { padding:4px 14px; border:0; border-radius:var(--radius-pill); background:transparent; color:var(--tone-secondary); font:inherit; font-size:var(--type-small); cursor:pointer; }
  button[aria-pressed="true"] { background:var(--tone-strong); color:var(--surface-1); }
</style>
