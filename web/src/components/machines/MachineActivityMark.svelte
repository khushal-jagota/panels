<script lang="ts">
  import { EXTERNAL_LOCALE, type TicketLocale } from "../../lib/ticketMachines";
  import type { ConversationSignal } from "../../lib/conversationSignal";
  import type { AgentHoldFacts } from "../../lib/ticketMachines";
  import ConversationSignalMark from "../ConversationSignalMark.svelte";
  import ExternalMachineActivityMark from "./ExternalMachineActivityMark.svelte";
  // Khushal chose that a page title shows no spinner for working or setting up.
  let {locale,machineId,signal,conversationId=null,completed=false,working=true,agentHold}: {locale?:TicketLocale;machineId?:string;signal?:Partial<ConversationSignal>;conversationId?:string|null;completed?:boolean;working?:boolean;agentHold?:AgentHoldFacts}=$props();
  let savedSignal = $derived(signal ? {...signal, working: signal.working && !completed && working, setting_up: signal.setting_up && !completed && working, running_command: signal.running_command && !completed && working} : undefined);
</script>
{#if locale === EXTERNAL_LOCALE}
  <ExternalMachineActivityMark {machineId} {locale} {signal} {conversationId} {completed} {working} {agentHold} />
{:else}
  <span style="display:contents" data-machine-activity-unknown={completed ? "true" : undefined}><ConversationSignalMark signal={savedSignal} {conversationId} /></span>
{/if}
