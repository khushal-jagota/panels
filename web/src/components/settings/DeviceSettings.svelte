<script module lang="ts">
  /* The device page names what it removed, and the list says so once after it returns there. */
  let removedName = $state<string | null>(null);
</script>

<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { shownReadError } from "../../lib/connectionSign";
  import { queries } from "../../lib/queryCatalogue";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { settingsHref } from "../../lib/settings/address";
  import { deviceText } from "../../lib/settings/statusText";
  import { onDeviceClock } from "../../lib/serverClock";
  import type { DeviceView } from "../../../../server/devices/contracts";
  import MachineSymbol from "../machines/MachineSymbol.svelte";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* Devices: the home, which is not removable, then each app that reached it. A row shows the
     name, kind and last use, and opens the device page: Added, Last used, then Remove and its
     confirm. The removed app erases itself when it next reaches the home. */
  let { detail = null }: { detail?: string | null } = $props();
  const devices = createQuery(() => queries.devices());
  let confirming = $state(false);
  let removing = $state(false);
  let error = $state<unknown>(null);

  const key = (device: DeviceView) => `${device.kind}/${device.device_id}`;
  const text = (device: DeviceView) => deviceText({
    ...device,
    added_at: onDeviceClock(device.added_at * 1000) / 1000,
    last_used_at: onDeviceClock(device.last_used_at * 1000) / 1000,
  });
  let shown = $derived(detail === null ? null : devices.data?.devices.find((device) => key(device) === detail) ?? null);

  // A new page starts without a confirm or an old error, and the list's note lasts one visit.
  $effect(() => {
    const onList = detail === null;
    confirming = false;
    error = null;
    return () => { if (onList) removedName = null; };
  });

  async function remove(device: DeviceView, title: string) {
    removing = true; error = null;
    try {
      await mutateJsonAndWaitForScreen(`/api/devices/${encodeURIComponent(device.kind)}/${encodeURIComponent(device.device_id)}`, { method: "DELETE" });
      removedName = title;
      location.hash = settingsHref("devices");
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

{#if detail === null}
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
          {@const row = text(device)}
          <SettingsRow label={row.title} description={row.description} href={settingsHref("devices", key(device))} rowId={`devices:${key(device)}`}>
            {#snippet lead()}<span class="device-mark">{@render glyph(device.kind)}</span>{/snippet}
          </SettingsRow>
        {/each}
      </SettingsSection>
    {/if}
  </SettingsPage>
{:else}
  {@const page = shown ? text(shown) : null}
  <SettingsPage title={page?.title ?? "Device"} parent={{ label: "Devices", href: settingsHref("devices") }}>
    {#if devices.isPending}
      <span class="skeleton-status" role="status">Loading device…</span>
    {:else if devices.isError && shownReadError(devices.error, devices.data !== undefined)}
      <div class="device-load-error"><ErrorLine error={devices.error} /><Button onclick={() => devices.refetch()}>Retry</Button></div>
    {:else if shown && page}
      <SettingsSection title={page.kind} first>
        <SettingsRow label="Added" description={page.added} rowId="device:added" />
        <SettingsRow label="Last used" description={page.lastUsed} rowId="device:last-used" />
      </SettingsSection>
      <SettingsSection title="Remove">
        {#if shown.this_device}
          <p class="device-note">This is the device you are using. To remove it, open Settings, Devices on another device.</p>
        {:else if !confirming}
          <div class="device-actions"><Button variant="secondary" class="device-remove" onclick={() => { confirming = true; error = null; }}>Remove…</Button></div>
        {:else}
          <div class="device-confirm" role="group" aria-label={`Remove ${page.title}`}>
            <p>{page.title} will no longer reach your Regular Staff. When it next connects, it erases what it kept and returns to its start. If you find it, you can add it again.</p>
            {#if error}<ErrorLine {error} />{/if}
            <div class="device-actions">
              <Button variant="secondary" class="device-remove" disabled={removing} onclick={() => void remove(shown, page.title)}>{removing ? "Removing…" : "Remove from Regular Staff"}</Button>
              <Button variant="ghost" disabled={removing} onclick={() => confirming = false}>Cancel</Button>
            </div>
          </div>
        {/if}
      </SettingsSection>
    {:else}
      <p class="device-note">This device is not on the Devices list. It may have been removed.</p>
    {/if}
  </SettingsPage>
{/if}

<style>
  .device-mark { flex:none; display:grid; place-items:center; width:var(--space-5); color:var(--tone-secondary); }
  .device-mark :global(svg) { width:18px; height:18px; }
  .device-load-error { display:flex; align-items:center; gap:var(--space-3); }
  .device-removed { margin:var(--space-3) 0 0; color:var(--tone-secondary); font-size:var(--type-small); }
  .device-confirm { display:grid; gap:var(--space-3); max-width:460px; padding:var(--space-3) 0 var(--space-4); }
  .device-confirm p { margin:0; color:var(--tone-secondary); }
  .device-actions { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-2); padding-top:var(--space-3); }
  .device-confirm .device-actions { padding-top:0; }
  .device-note { margin:var(--space-3) 0 0; max-width:460px; color:var(--tone-secondary); }
  .device-actions :global(.device-remove) { color:var(--accent-error); }
</style>
