<script lang="ts">
  import type { MemoryAccount } from "../../../../server/memory_sources/contracts";
  import { channelsText } from "../../lib/memory/sources";
  import Button from "../Button.svelte";
  import SettingsSheet from "../settings/SettingsSheet.svelte";
  import CalendarList from "./CalendarList.svelte";
  import ChannelList from "./ChannelList.svelte";

  /* "4 channels", which opens the list of them. */
  let { account }: { account: MemoryAccount } = $props();
  const calendar = $derived(account.service === "googlecalendar");
  const title = $derived(calendar ? "Calendars" : "Channels");
  const label = $derived(calendar ? account.calendars === "all" ? "all calendars" : account.calendars === 1 ? "1 calendar" : `${account.calendars} calendars` : channelsText(account.channels ?? 0));
  let sheet: SettingsSheet;
  let open = $state(false);
</script>

<button type="button" class="channels-button" aria-label={`${title} of ${account.name ?? account.service_name}`} onclick={() => { open = true; sheet.open(); }}>{label}</button><!--
  No space here, because a full stop can follow.
--><SettingsSheet {title} scrimCancels bind:this={sheet} onCancel={() => void sheet.close()} onClosed={() => { open = false; }}>
  <p>{account.service_name}{account.name ? `, ${account.name}` : ""}</p>
  {#if open}<div>{#if calendar}<CalendarList accountId={account.account_id} />{:else}<ChannelList accountId={account.account_id} />{/if}</div>{/if}
  <div class="settings-actions"><Button variant="primary" onclick={() => void sheet.close()}>Done</Button></div>
</SettingsSheet>

<style>
  .channels-button { padding:0; border:0; background:none; color:var(--tone-secondary); font:inherit; text-decoration:underline; text-underline-offset:2px; cursor:pointer; }
  .channels-button:hover { color:var(--tone-strong); }
</style>
