<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { shownReadError } from "../../lib/connectionSign";
  import { queries } from "../../lib/queryCatalogue";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { deviceText } from "../../lib/settings/statusText";
  import { onDeviceClock } from "../../lib/serverClock";
  import type { DeviceView } from "../../../../server/devices/contracts";
  import MachineSymbol from "../machines/MachineSymbol.svelte";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* Devices: the home, which is not removable, then each app that reached it. Remove asks to
     confirm in the row. The removed app erases itself when it next reaches the home. */
  const devices = createQuery(() => queries.devices());
  let confirming = $state<string | null>(null);
  let removing = $state(false);
  let error = $state<unknown>(null);
  let removedName = $state<string | null>(null);

  const key = (device: DeviceView) => `${device.kind}/${device.device_id}`;
  async function remove(device: DeviceView, title: string) {
    removing = true; error = null;
    try {
      await mutateJsonAndWaitForScreen(`/api/devices/${encodeURIComponent(device.kind)}/${encodeURIComponent(device.device_id)}`, { method: "DELETE" });
      confirming = null;
      removedName = title;
    } catch (cause) { error = cause; }
    finally { removing = false; }
  }
</script>

{#snippet glyph(kind: DeviceView["kind"])}
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if kind === "ios"}<rect x="6" y="2.5" width="8" height="15" rx="2" /><path d="M9 15h2" />
    {:else if kind === "desktop"}<rect x="3.5" y="4" width="13" height="9" rx="1.5" /><path d="M2 16h16" />
    {:else}<circle cx="10" cy="10" r="7" /><path d="M3 10h14M10 3c2 2.2 2.8 4.5 2.8 7S12 14.8 10 17c-2-2.2-2.8-4.5-2.8-7S8 5.2 10 3" />{/if}
  </svg>
{/snippet}

<SettingsPage title="Devices">
  {#if devices.isPending}
    <span class="skeleton-status" role="status">Loading devices…</span>
  {:else if devices.isError && shownReadError(devices.error, devices.data !== undefined)}
    <div class="device-load-error"><ErrorLine error={devices.error} /><Button onclick={() => devices.refetch()}>Retry</Button></div>
  {:else if devices.data}
    <SettingsSection title="Your Regular Staff" first>
      <SettingsRow label={devices.data.home.name} description="Your Regular Staff lives here" rowId="devices:home">
        {#snippet lead()}<span class="device-mark"><MachineSymbol icon={devices.data.home.icon} /></span>{/snippet}
      </SettingsRow>
    </SettingsSection>
    <SettingsSection title="Devices">
      {#if removedName}<p class="device-removed" role="status">{removedName} removed</p>{/if}
      {#each devices.data.devices as device (key(device))}
        {@const text = deviceText({ ...device, added_at: onDeviceClock(device.added_at * 1000) / 1000, last_used_at: onDeviceClock(device.last_used_at * 1000) / 1000 })}
        <SettingsRow label={text.title} description={text.description} rowId={`devices:${key(device)}`}>
          {#snippet lead()}<span class="device-mark">{@render glyph(device.kind)}</span>{/snippet}
          {#snippet control()}
            {#if !device.this_device && confirming !== key(device)}
              <Button variant="ghost" onclick={() => { confirming = key(device); error = null; removedName = null; }} aria-label={`Remove ${text.title}`}>Remove</Button>
            {/if}
          {/snippet}
          {#snippet after()}
            {#if confirming === key(device)}
              <div class="device-confirm" role="group" aria-label={`Remove ${text.title}`}>
                <p>{text.title} will no longer reach your Regular Staff. When it next connects, it erases what it kept and returns to its start. If you find it, you can add it again.</p>
                {#if error}<ErrorLine {error} />{/if}
                <div class="device-actions">
                  <Button variant="secondary" class="device-remove" disabled={removing} onclick={() => void remove(device, text.title)}>{removing ? "Removing…" : "Remove from Regular Staff"}</Button>
                  <Button variant="ghost" disabled={removing} onclick={() => confirming = null}>Cancel</Button>
                </div>
              </div>
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
    </SettingsSection>
  {/if}
</SettingsPage>

<style>
  .device-mark { flex:none; display:grid; place-items:center; width:var(--space-5); color:var(--tone-secondary); }
  .device-mark :global(svg) { width:18px; height:18px; }
  .device-load-error { display:flex; align-items:center; gap:var(--space-3); }
  .device-removed { margin:var(--space-3) 0 0; color:var(--tone-secondary); font-size:var(--type-small); }
  .device-confirm { display:grid; gap:var(--space-3); max-width:460px; padding:0 0 var(--space-4) calc(var(--space-5) + var(--space-4)); }
  .device-confirm p { margin:0; color:var(--tone-secondary); }
  .device-actions { display:flex; align-items:center; gap:var(--space-2); }
  .device-actions :global(.device-remove) { color:var(--accent-error); }
  @media (max-width: 720px) { .device-confirm { padding-left:0; } }
</style>
