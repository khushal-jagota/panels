<script lang="ts">
  import SettingsPage from "../components/settings/SettingsPage.svelte";
  import { untrack, type Snippet } from "svelte";
  import { keepsPage } from "../lib/keptPage.svelte";
  import type { SettingsSection } from "../lib/settings/address";
  import AppearanceSettings from "../components/settings/AppearanceSettings.svelte";
  import NotificationSettings from "../components/settings/NotificationSettings.svelte";
  import AgentSettings from "../components/settings/AgentSettings.svelte";
  import ScheduleSettings from "../components/settings/ScheduleSettings.svelte";
  import ProjectSettings from "../components/settings/ProjectSettings.svelte";
  import WorkerSettings from "../components/settings/WorkerSettings.svelte";
  import PackageSettings from "../components/settings/PackageSettings.svelte";
  import ArchivedSettings from "../components/settings/ArchivedSettings.svelte";
  import MemorySettings from "../components/settings/MemorySettings.svelte";
  import ErrorLine from "../components/ErrorLine.svelte";
  import UsageSettings from "../components/settings/UsageSettings.svelte";
  import MachineSettings from "../components/settings/MachineSettings.svelte";
  import DeviceSettings from "../components/settings/DeviceSettings.svelte";
  import BackendSettings from "../components/settings/BackendSettings.svelte";
  import ConnectionSettings from "../components/settings/ConnectionSettings.svelte";
  import DiagnosticsSettings from "../components/settings/DiagnosticsSettings.svelte";
  import StickerSettings from "../components/settings/StickerSettings.svelte";
  import StorySettings from "../components/settings/StorySettings.svelte";
  import WrappedSettings from "../components/settings/WrappedSettings.svelte";
  import { parseUsageSelection } from "../lib/usageAddress";

  /* The Settings page. Its section list opens in the sidebar's bottom card. */
  let { section = "notifications", detail = null, settled }: { settled: Snippet; section?: SettingsSection; detail?: string | null } = $props();
  // The tabs of Usage are one page.
  keepsPage(untrack(() => section === "usage" || detail === null ? `settings:${section}` : `settings:${section}/${detail}`));
</script>

<div class="settings-screen" class:story-reader={section === "stories" && detail !== null} data-screen="settings" data-settings-section={section}>
  {#if section === "settled"}<SettingsPage title="Settled">{@render settled()}</SettingsPage>
  {:else if section === "appearance"}<AppearanceSettings />
  {:else if section === "notifications"}<NotificationSettings />
  {:else if section === "agents"}<AgentSettings {detail} />
  {:else if section === "projects"}<ProjectSettings {detail} />
  {:else if section === "schedules"}<ScheduleSettings />
  {:else if section === "workers"}<WorkerSettings {detail} />
  {:else if section === "packages"}<PackageSettings {detail} />
  {:else if section === "stories"}<StorySettings {detail} />
  {:else if section === "wrapped"}<WrappedSettings />
  {:else if section === "archived"}<ArchivedSettings />
  {:else if section === "self-improving" && detail === "setup"}{#await import("../components/memory/MemorySetup.svelte") then setup}<setup.default />{:catch error}<ErrorLine {error} />{/await}
  {:else if section === "self-improving"}<MemorySettings />
  {:else if section === "usage"}<UsageSettings tab={parseUsageSelection(detail ? [detail] : [])?.tab ?? "limits"} />
  {:else if section === "devices"}<DeviceSettings {detail} />
  {:else if section === "machines"}<MachineSettings {detail} />
  {:else if section === "backends"}<BackendSettings {detail} />
  {:else if section === "connections"}<ConnectionSettings />
  {:else if section === "stickers"}<StickerSettings />
  {:else}<DiagnosticsSettings />{/if}
</div>

<style>
  .story-reader { height:100%; }
  /* The scroller clips at its own edge. It takes the pane's side padding, so that a control
     whose label stands on the text line keeps its full background and focus ring. */
  :global(.destination-pane--settings.destination-pane--document > .resource > .skeleton-content) { inset-inline:calc(-1 * var(--space-4)); padding-inline:var(--space-4); }
</style>
