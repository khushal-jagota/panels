<script module lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  /* The device page names what it removed, and the list says so once after it returns there. */
  let removedName = $state<string | null>(null);
</script>

<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { settingsHref } from "../../lib/settings/address";
  import { deviceText } from "../../lib/settings/statusText";
  import { errorMessage } from "../../lib/ui";
  import AgentProgramResults from "./AgentProgramResults.svelte";
  import { programResults } from "../../lib/updates/agentPrograms.svelte";
  import { RELEASE_PAGE_HREF } from "../../lib/updates/releasePage.svelte";
  import { onDeviceClock } from "../../lib/serverClock";
  import type { DeviceView } from "../../../../server/devices/contracts";
  import MachineSymbol from "../machines/MachineSymbol.svelte";
  import Button from "../Button.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* Devices: the home, which is not removable, with the page of its release, then each app that reached it. A row shows the
     name, kind and last use, and opens the device page: its facts, then the Remove row, which
     always says what Remove does and asks once more in its buttons. The removed app erases itself when it next reaches the home. */
  let { detail = null }: { detail?: string | null } = $props();
  const devices = createQuery(() => queries.devices());
  const updates = createQuery(() => queries.updates());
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
      visit(settingsHref("devices"));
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
    <SettingsRead error={devices.error} hasData={devices.data !== undefined} onRetry={() => devices.refetch()} loadingText="Loading devices…">
      {#if devices.data}
        <SettingsSection title="Your Regular Staff" first>
          <SettingsRow label={devices.data.home.name} description="Your Regular Staff lives here" rowId="devices:home">
            {#snippet lead()}<MachineSymbol icon={devices.data.home.icon} />{/snippet}
          </SettingsRow>
          {#if updates.data?.agent_programs?.length}
            <SettingsRow label="Agent programs" description="Results of the last update" href={programResults} />
          {/if}
          {#if updates.data?.release_page}
            <SettingsRow label="What has changed" description={updates.data.release_page.release} href={RELEASE_PAGE_HREF} rowId="devices:what-has-changed" />
          {/if}
        </SettingsSection>
        {#if devices.data.devices.length > 0 || removedName}
        <SettingsSection title="Devices">
          {#snippet aside()}<span role="status">{removedName ? `${removedName} removed` : ""}</span>{/snippet}
          {#each devices.data.devices as device (key(device))}
            {@const row = text(device)}
            <SettingsRow label={row.title} description={row.description} href={settingsHref("devices", key(device))} rowId={`devices:${key(device)}`}>
              {#snippet lead()}{@render glyph(device.kind)}{/snippet}
            </SettingsRow>
          {/each}
        </SettingsSection>
        {/if}
      {/if}
    </SettingsRead>
  </SettingsPage>
{:else if detail === "agent-programs"}
  <SettingsRead error={updates.error} hasData={updates.data !== undefined} onRetry={() => updates.refetch()} loadingText="Checking agent programs…">
    {#if updates.data}<AgentProgramResults status={updates.data} />{/if}
  </SettingsRead>
{:else}
  {@const page = shown ? text(shown) : null}
  <SettingsPage title={page?.title ?? "Device"} parent={{ label: "Devices", href: settingsHref("devices") }}>
    <SettingsRead error={devices.error} hasData={devices.data !== undefined} onRetry={() => devices.refetch()} loadingText="Loading device…">
      {#if shown && page}
        <SettingsSection first>
          <SettingsRow label="Kind" value={{ text: page.kind }} rowId="device:kind" />
          <SettingsRow label="Added" value={{ text: page.added }} rowId="device:added" />
          <SettingsRow label="Last used" value={{ text: page.lastUsed }} rowId="device:last-used" />
        </SettingsSection>
        <SettingsSection>
          {#if shown.this_device}
            <SettingsRow label="Remove" description="This is the device you are using. To remove it, open Settings, Devices on another device." rowId="device:remove" />
          {:else}
            <SettingsRow label="Remove" rowId="device:remove" stack={confirming} error={error ? errorMessage(error) : null}
              description={`${page.title} will no longer reach your Regular Staff. When it next connects, it erases what it kept and returns to its start. If you find it, you can add it again.`}>
              {#snippet control()}
                {#if confirming}
                  <!-- This button comes up under the pointer, so the second click of a double click on "Remove…" does nothing. -->
                  <Button variant="ghost" disabled={removing} onclick={() => { confirming = false; error = null; }}>Cancel</Button>
                  <Button class="device-remove" disabled={removing} onclick={event => { if (event.detail <= 1) void remove(shown, page.title); }}>{removing ? "Removing…" : "Remove from Regular Staff"}</Button>
                {:else}
                  <Button class="device-remove" onclick={() => { confirming = true; error = null; }}>Remove…</Button>
                {/if}
              {/snippet}
            </SettingsRow>
          {/if}
        </SettingsSection>
      {:else}
        <SettingsSection first><p class="settings-none">This device is not on the Devices list. It may have been removed.</p></SettingsSection>
      {/if}
    </SettingsRead>
  </SettingsPage>
{/if}

<style>
  :global(.button.device-remove:not(:disabled)) { color:var(--accent-error); }
</style>
