<script lang="ts">
  import { onMount } from "svelte";
  import { changeSources } from "../../lib/memory/sources";
  import { errorMessage } from "../../lib/ui";
  import CalendarList from "./CalendarList.svelte";
  import ChannelList from "./ChannelList.svelte";

  /* The end of the connect sheet when a page of the memory opened it. The person connected the account for the
     memory, so its switch goes on here. */
  let { accountId, slack = false, calendar = false, contacts = false, setup }: { accountId: string; slack?: boolean; calendar?: boolean; /** Apple Contacts of the Mac, not its messages. */ contacts?: boolean; /** The memory is not on yet. */ setup: boolean } = $props();
  let now = $state<"saving" | "on" | "failed">("saving");
  let error = $state("");
  onMount(() => {
    changeSources(contacts ? { account_id: accountId, learns_contacts: true } : { account_id: accountId, learns: true }).then(() => { now = "on"; }, problem => { now = "failed"; error = errorMessage(problem); });
  });
</script>

{#if now === "failed"}
  <p class="line error" role="alert">Self-improving staff does not learn from it yet. {error}</p>
{:else}
  <p class="line">{calendar ? "Choose the calendars that your staff learns from." : slack ? "Choose the channels that your staff learns from." : setup ? "Self-improving staff will learn from it after you turn it on." : "Self-improving staff now learns from it."}</p>
  {#if calendar && now === "on"}<CalendarList {accountId} />{/if}
  {#if slack && now === "on"}<ChannelList {accountId} />{/if}
{/if}

<style>
  .line { margin:calc(-1 * var(--space-4)) 0 var(--space-4); font-size:var(--type-row); line-height:1.5; color:var(--tone-tertiary); text-align:center; overflow-wrap:anywhere; }
  .line.error { color:var(--accent-error); }
</style>
