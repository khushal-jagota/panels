<script lang="ts">
  import { connectionCardLine } from "../../lib/conversation/connectionCard";
  import type { Snippet } from "svelte";
  import ConversationCredentialRequestCard from './ConversationCredentialRequestCard.svelte';
  import UserMessage from "./UserMessage.svelte";
  import WorkerStepMessage from "./WorkerStepMessage.svelte";
  import LinkedText from "../LinkedText.svelte";
  import MessagePieces from "./MessagePieces.svelte";
  import MessageActions from "./MessageActions.svelte";
  import TranscriptStatusRow from "./TranscriptStatusRow.svelte";
  import SystemLine from "./SystemLine.svelte";
  import TicketCreatedRow from "./TicketCreatedRow.svelte";
  import PackageDraftRow from "../packages/PackageDraftRow.svelte";
  import ProposalRow from "./ProposalRow.svelte";
  import ConversationItem from "./items/ConversationItem.svelte";
  import AskItem from "./items/AskItem.svelte";
  import MessageSentItem from "./items/MessageSentItem.svelte";
  import { SUBAGENT_LABEL } from "../../lib/conversation/toolCallPresentation";
  import { isPromptRow, workerStepRefusal } from "../../lib/conversation/transcript";
  import {
    type ThreadItem
  } from "../../lib/conversation/threadLayout";
  import {
    type ConversationLens
  } from "../../lib/conversation/lens";
  import {
    AUTOMATIC_COMPACTION_NOT_CONFIRMED_SENTENCE,
    CONTEXT_COMPACTED_SENTENCE,
    turnEndingStatus,
    TURN_STOPPED_STATUS,
  } from "../../lib/conversation/transcript";
  import { modelDisplayName } from "../../lib/conversation/composer";
  import type { BackendModel } from "../../lib/conversation/wire";
  import { SvelteSet } from "svelte/reactivity";

  let {
    activityUncertain = false,
    destinationName,
    lens,
    conversationId,
    models = [],
    ownSenderLabel = null,
    projectedItems,
    narration = null,
    commandName = null,
    taskGone = false,
    taskDetails, nested = false
  }: {
    projectedItems: readonly ThreadItem[];
    commandName?: string | null;
    taskGone?: boolean;
    taskDetails?: Snippet;
    nested?: boolean;
    narration?: boolean | null;
    activityUncertain?: boolean;
    destinationName?: string;
    lens: ConversationLens;
    conversationId: string;
    models?: readonly BackendModel[];
    ownSenderLabel?: string | null;
  } = $props();

  function runValuesLine(model: string | null, reasoningEffort: string | null): string {
    const parts = [modelDisplayName(models, model) ?? "the backend's own model"];
    if (reasoningEffort) parts.push(reasoningEffort.charAt(0).toUpperCase() + reasoningEffort.slice(1));
    return `Model changed to ${parts.join(" ")}`;
  }

  /** Which items the reader opened, by row key. Each row draws its own transcript, so this
   *  lives as long as the row. */
  let openItems = new SvelteSet<string>();
  function toggleItem(key: string): void {
    if (openItems.has(key)) openItems.delete(key);
    else openItems.add(key);
  }
  function taskEnding(taskStatus: string | null): string | null {
    if (taskStatus === "timed_out") return "Timed out";
    return taskStatus === "failed" ? "Failed" : taskStatus === "killed" || taskStatus === "stopped" ? "Stopped" : null;
  }

</script>

{#snippet lineWords(text: string)}<div class="cv-item-words c2-line-words"><LinkedText {text} /></div>{/snippet}

<div class="c2-transcript" data-conversation-transcript>
  {#each projectedItems as item (item.key)}
    {#if item.row.kind === "prompt" && item.row.workerStep}
      <WorkerStepMessage opener={item.row.workerStep} {lens} {conversationId} />
    {:else if item.row.kind === "prompt_refused" && item.row.workerStep}
      <WorkerStepMessage opener={item.row.workerStep} {lens} {conversationId}
        outcome={{ kind: "refused", reason: workerStepRefusal(item.row.reason), detail: item.row.sentence }} />
    {:else if item.row.kind === "prompt_uncertain" && item.row.workerStep}
      <WorkerStepMessage opener={item.row.workerStep} {lens} {conversationId} outcome={{ kind: "uncertain" }} />
    {:else if isPromptRow(item.row)}
      <UserMessage {lens} presentationRowKey={item.key} row={item.row} {conversationId} {ownSenderLabel}/>
    {:else if item.row.kind === "agent_turn_started"}
      <SystemLine mark="dot" data-conversation-row="agent_turn_started">{item.row.reason}</SystemLine>
    {:else if item.row.kind === "background_task_started" || item.row.kind === "background_task_ended"}
      {@const subagent = item.row.kind === "background_task_started" && item.row.launchesSubagent}
      {@const taskStatus = item.row.taskStatus}
      <ConversationItem icon={subagent ? "agent" : "background"} status={taskStatus === null && !taskGone ? "running" : "done"} turning={!activityUncertain}
        label={subagent ? SUBAGENT_LABEL : "Background task"} preview={item.row.taskDescription} ended={taskEnding(taskStatus)}
        {nested} details={taskDetails} open={openItems.has(item.key)} onToggle={() => toggleItem(item.key)}
        data-conversation-row={item.row.kind} data-conversation-task-status={taskStatus ?? (taskGone ? "gone" : "running")}/>
    {:else if item.row.kind === "message_to_agent"}
      <MessageSentItem {lens} row={item.row} {conversationId}/>
    {:else if item.row.kind === "agent_message"}
      {@const isNarration = lens === "full" && !item.row.toOwner && (narration ?? true)}
      <article class="chat-a" class:chat-a--narration={isNarration} data-conversation-row="agent_message" data-conversation-to-owner={item.row.toOwner ? "" : undefined} data-conversation-source-key={item.row.key}>
        <MessagePieces presentationRowKey={item.key} content={item.row.content} {conversationId} />
        <MessageActions content={item.row.content} createdAt={item.row.createdAt} />
      </article>
    {:else if item.row.kind === "streaming_agent_message"}
      <article class="chat-a c2-streaming" data-conversation-row="streaming">
        <MessagePieces content={[{ piece: "text", text: item.row.text }]} {conversationId} growing />
      </article>
    {:else if item.row.kind === 'credential_request'}
      <ConversationCredentialRequestCard request={item.row.request} />
    {:else if item.row.kind === "connection_card"}
      <SystemLine mark="info" data-conversation-row="connection_card">{connectionCardLine(item.row.card)}</SystemLine>
    {:else if item.row.kind === "permission_ask" || item.row.kind === "user_input"}
      <AskItem row={item.row} {activityUncertain} {destinationName} {conversationId}/>
    {:else if item.row.kind === "model_changed"}
      <SystemLine mark="model" role="separator" data-conversation-row="model_changed">{runValuesLine(item.row.model, item.row.reasoningEffort)}</SystemLine>
    {:else if item.row.kind === "context_compacted"}
      <!-- The seam the old pane drew for the same thing, in the same stylesheet. What was
           before it has gone from the agent's memory, and a thread that just stopped
           mentioning it would read as an agent that forgot. -->
      <SystemLine mark="compact" role="separator" data-conversation-row="context_compacted">{CONTEXT_COMPACTED_SENTENCE}</SystemLine>
    {:else if item.row.kind === "safety_check_refused"}
      {@const reason = item.row.reason}
      {#snippet reasonWords()}{@render lineWords(reason ?? "")}{/snippet}
      <ConversationItem icon="shield-x" label="Safety check blocked" preview={item.row.toolName} previewLiteral
        details={reason ? reasonWords : undefined} open={openItems.has(item.key)} onToggle={() => toggleItem(item.key)}
        data-conversation-row="safety_check_refused"/>
    {:else if item.row.kind === "system_notice"}
      {@const text = item.row.noticeText}
      {#snippet noticeWords()}{@render lineWords(text)}{/snippet}
      <ConversationItem icon="model" label="Model" details={text ? noticeWords : undefined} open={openItems.has(item.key)} onToggle={() => toggleItem(item.key)}
        copyText={() => text} data-conversation-row="system_notice"/>
    {:else if item.row.kind === "ticket_created"}
      <TicketCreatedRow ticketId={item.row.ticketId} title={item.row.title} />
    {:else if item.row.kind === "package_drafted"}
      <PackageDraftRow managerId={item.row.managerId} title={item.row.title} />
    {:else if item.row.kind === "proposal_filed" || item.row.kind === "proposal_decided"}
      <ProposalRow ticketId={item.row.ticketId} ticketTitle={item.row.ticketTitle} fieldLabel={item.row.fieldLabel}
        decision={item.row.kind === "proposal_decided" ? item.row.decision : null} />
    {:else if item.row.kind === "command_reply"}
      <!-- The backend answered a slash command itself. Its words are kept whole, quiet and
           in the tool voice, because they are the backend's output rather than the agent's. -->
      {@const reply = item.row.replyText}
      {@const key = item.key}
      <ConversationItem icon="command" label="Command" preview={commandName ?? null} previewLiteral
        open={openItems.has(key)} onToggle={() => toggleItem(key)}
        detailsOutput={reply} copyText={() => reply} data-conversation-row="command_reply"/>
    {:else if item.row.kind === "turn_ended" && item.row.automaticCompactionResult === "not_compacted"}
      <SystemLine role="status" data-conversation-row="turn_ended">{AUTOMATIC_COMPACTION_NOT_CONFIRMED_SENTENCE}</SystemLine>
    {:else if item.row.kind === "turn_ended" && turnEndingStatus(item.row.ending, item.row.errorSummary) !== null}
      <TranscriptStatusRow focus={lens === "focus"} status={turnEndingStatus(item.row.ending, item.row.errorSummary, null, item.row.savedSessionMissing)!} role={item.row.ending === "failed" ? "alert" : "status"} data-conversation-row="turn_ended"/>
    {:else if item.row.kind === "turn_stopped"}
      <TranscriptStatusRow status={TURN_STOPPED_STATUS} role="status" data-conversation-row="turn_stopped"/>
    {/if}
  {/each}
</div>

<style>
  .c2-transcript { display: contents; }
  .chat-a { position: relative; }
  .c2-line-words { white-space: pre-wrap; }
</style>
