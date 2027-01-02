<script lang="ts">
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";
  import { settingsView } from "../../lib/pageReads";
  import { SETTINGS_GROUPS, settingsHref, settingsSectionLabel, type SettingsSection } from "../../lib/settings/address";
  import { openAddIPhone } from "../../lib/iphone/addIPhone.svelte";
  import { selfImprovingStaffIsShown } from "../../lib/memory/shown";
  import PageLine from "../pageHeader/PageLine.svelte";
  import SettingsSectionIcon from "./SettingsSectionIcon.svelte";

  /* The Settings sections, each with its icon, in four groups that space separates. In the
     wide layout they open in the sidebar's bottom card while Settings is on the page; on a
     phone they are Settings' first screen, and each group is one card. */
  let { section, page = false }: { section: SettingsSection | null; page?: boolean } = $props();
  void settingsView();
</script>

<nav class="settings-sections" class:settings-sections--page={page} aria-label="Settings" data-settings-sections>
  {#if page}<PageLine facts={["Settings"]} /><h1 class="settings-sections-title">Settings</h1>{/if}
  {#each SETTINGS_GROUPS as group (group[0].key)}
    <div class="settings-sections-group">
      {#each group.filter(({ key }) => key !== "self-improving" || $selfImprovingStaffIsShown) as item (item.key)}
        <a class="settings-sections-item" {...item.key === "usage" ? shortcutAttributes("usage") : {}} href={settingsHref(item.key)} aria-current={section === item.key ? "page" : undefined} data-settings-section={item.key}>
          <SettingsSectionIcon section={item.key} />{item.label}
          {#if page}{@render end()}{/if}
        </a>
      {/each}
    </div>
  {/each}
  <div class="settings-sections-group">
    <button type="button" class="settings-sections-item settings-iphone-link" onclick={openAddIPhone} data-add-iphone-open>
      <SettingsSectionIcon section="iphone" />Add iPhone
    </button>
    <a class="settings-sections-item" href={settingsHref("stickers")} aria-current={section === "stickers" ? "page" : undefined} data-settings-section="stickers">
      <SettingsSectionIcon section="stickers" />{settingsSectionLabel("stickers")}
      {#if page}{@render end()}{/if}
    </a>
  </div>
</nav>

{#snippet end()}<svg class="settings-sections-end" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5.5 6.5 6.5L9 18.5" /></svg>{/snippet}

<style>
  .settings-sections { display:flex; flex-direction:column; }
  .settings-sections-group + .settings-sections-group { margin-top:var(--space-2); }
  .settings-sections-item { position:relative; display:flex; align-items:center; gap:10px; height:30px; padding:0 9px; border-radius:var(--radius-md); color:var(--tone-secondary); font-size:var(--type-row); text-decoration:none; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); --focus-offset:calc(-1 * var(--focus-width)); }
  .settings-sections-item :global(svg) { flex:none; width:16px; height:16px; color:var(--tone-tertiary); transition:color var(--motion-fast) var(--motion-ease); }
  .settings-iphone-link { width:100%; border:0; background:none; font-family:inherit; text-align:left; cursor:pointer; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .settings-sections-item:hover { background:var(--wash-hover); color:var(--tone-strong); } }
  .settings-sections-item[aria-current="page"] { background:var(--wash-selected); color:var(--tone-strong); }
  .settings-sections-item:is(:hover, [aria-current="page"]) :global(svg) { color:currentColor; }
  .settings-sections-item .settings-sections-end { width:12px; height:12px; margin-left:auto; color:var(--tone-faint); }
  .settings-sections--page { padding:var(--page-top) 0 var(--space-page-tail); }
  .settings-sections-title { margin:0 0 var(--space-4); font-size:var(--type-page-title); font-weight:var(--weight-page-title); letter-spacing:var(--tracking-page-title); color:var(--tone-strong); }
  .settings-sections--page .settings-sections-group { overflow:clip; background:var(--page-card-fill); box-shadow:var(--page-card-lift); border-radius:var(--page-card-radius); }
  .settings-sections--page .settings-sections-group + .settings-sections-group { margin-top:var(--space-5); }
  .settings-sections--page .settings-sections-item { gap:var(--space-3); min-height:54px; padding:0 var(--page-card-pad); border-radius:0; color:var(--tone-primary); font-size:var(--type-body); }
  .settings-sections--page .settings-sections-item > :global(svg:first-child) { width:18px; height:18px; margin:0 3px; }
  .settings-sections--page .settings-sections-item + .settings-sections-item::before { content:""; position:absolute; top:0; left:calc(var(--page-card-pad) + 24px + var(--space-3)); right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .settings-sections--page .settings-sections-item:hover { background:var(--wash-context); } }
  .settings-sections--page .settings-sections-end { width:14px; height:14px; }
  @media (prefers-reduced-motion: reduce) { .settings-sections-item, .settings-sections-item :global(svg) { transition:none; } }
</style>
