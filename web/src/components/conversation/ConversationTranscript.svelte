<script lang="ts">
  import ConnectionCard from "../connections/ConnectionCard.svelte";
  import { getContext, type Snippet } from "svelte";
  import { DOCKED_PERMISSION } from "../../lib/conversation/askEntrance";
  const docked = getContext<(() => string | undefined | null) | undefined>(DOCKED_PERMISSION);
  import KeyRequestCard from "../connections/KeyRequestCard.svelte";
  import LinkedText from "../LinkedText.svelte";
  import UserMessage from "./UserMessage.svelte";
  import WorkerStepMessage from "./WorkerStepMessage.svelte";
  import MessagePieces from "./MessagePieces.svelte";
  import MessageActions from "./MessageActions.svelte";
  import TurnEndingItem from "./TurnEndingItem.svelte";
  import ManagerCreatedRow from "./ManagerCreatedRow.svelte";
  import TicketLinkRow from "./TicketLinkRow.svelte";
  import ManagerSetup from "../packages/ManagerSetup.svelte";
  import PackageDraftRow from "../packages/PackageDraftRow.svelte";
  import ProposalRow from "./ProposalRow.svelte";
  import ConversationItem from "./items/ConversationItem.svelte";
  import MessageWords from "./items/MessageWords.svelte";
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
  import { runValuesName } from "../../lib/conversation/composer";
  import { messageContentText, type BackendModel } from "../../lib/conversation/wire";

  let {
    activityUncertain = false,
    destinationName,
    lens,
    conversationId,
    models = [],
    ownSenderLabel = null,
    projectedItems,
    workingNote = false,
    commandName = null,
    taskGone = false,
    taskDetails, nested = false
  }: {
    projectedItems: readonly ThreadItem[];
    commandName?: string | null;
    taskGone?: boolean;
    taskDetails?: Snippet;
    nested?: boolean;
    /** Words that the agent wrote during its work, not to the person. */
    workingNote?: boolean;
    activityUncertain?: boolean;
    destinationName?: string;
    lens: ConversationLens;
    conversationId: string;
    models?: readonly BackendModel[];
    ownSenderLabel?: string | null;
  } = $props();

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
        outcome={{ kind: "refused", reason: workerStepRefusal(item.row.reason, item.row.sentence), detail: item.row.sentence }} />
    {:else if item.row.kind === "prompt_uncertain" && item.row.workerStep}
      <WorkerStepMessage opener={item.row.workerStep} {lens} {conversationId} />
    {:else if isPromptRow(item.row)}
      <UserMessage full={lens === "full"} presentationRowKey={item.key} row={item.row} {conversationId} {ownSenderLabel}/>
    {:else if item.row.kind === "agent_turn_started"}
      <ConversationItem icon="clock" label="Turn started" preview={item.row.reason} data-conversation-row="agent_turn_started"/>
    {:else if item.row.kind === "background_task_started" || item.row.kind === "background_task_ended"}
      {@const subagent = item.row.kind === "background_task_started" && item.row.launchesSubagent}
      {@const taskStatus = item.row.taskStatus}
      <ConversationItem icon={subagent ? "agent" : "background"} status={taskStatus === null && !taskGone ? "running" : "done"} turning={!activityUncertain}
        label={subagent ? SUBAGENT_LABEL : "Background task"} preview={item.row.taskDescription} ended={taskEnding(taskStatus)} failed={taskStatus === "failed" || taskStatus === "timed_out"}
        {nested} details={taskDetails}
        data-conversation-row={item.row.kind} data-conversation-task-status={taskStatus ?? (taskGone ? "gone" : "running")}/>
    {:else if item.row.kind === "message_to_agent"}
      <MessageSentItem row={item.row} {conversationId}/>
    {:else if item.row.kind === "agent_message"}
      {@const content = item.row.content}
      {#if workingNote}
        {#snippet noteWords()}<MessageWords {content} {conversationId} />{/snippet}
        <ConversationItem icon="edit" label="Working note" preview={messageContentText(content).trimStart().split("\n", 1)[0]} details={noteWords}
          copyText={() => messageContentText(content)} data-conversation-row="agent_message" data-conversation-working-note=""/>
      {:else}
      <article class="chat-a" data-conversation-row="agent_message" data-conversation-to-owner={item.row.toOwner ? "" : undefined} data-conversation-source-key={item.row.key}>
        <MessagePieces presentationRowKey={item.key} content={item.row.content} {conversationId} />
        <MessageActions content={item.row.content} createdAt={item.row.createdAt} />
      </article>
      {/if}
    {:else if item.row.kind === 'credential_request'}
      <KeyRequestCard request={item.row.request} />
    {:else if item.row.kind === "connection_card"}
      <ConnectionCard card={item.row.card} />
    {:else if item.row.kind === "permission_ask" || item.row.kind === "user_input"}
      {#if item.row.kind !== "permission_ask" || item.row.state !== "live" || item.row.askId !== docked?.()}
        <AskItem row={item.row} {activityUncertain} {destinationName} {conversationId}/>
      {/if}
    {:else if item.row.kind === "model_changed"}
      <ConversationItem icon="model" label="Model changed" preview={`to ${runValuesName(models, item.row.model, item.row.reasoningEffort)}`} data-conversation-row="model_changed"/>
    {:else if item.row.kind === "context_compacted"}
      {#snippet compacted()}<div class="cv-item-words">The agent now works from a summary of the conversation above this line.</div>{/snippet}
      <ConversationItem icon="compact" label={CONTEXT_COMPACTED_SENTENCE} details={compacted} data-conversation-row="context_compacted"/>
    {:else if item.row.kind === "safety_check_refused"}
      {@const { reason, toolName } = item.row}
      {#snippet reasonWords()}{@render lineWords(reason ?? "")}{/snippet}
      <ConversationItem icon="shield-x" label="Safety check blocked" preview={toolName} previewLiteral
        details={reason ? reasonWords : undefined} data-conversation-row="safety_check_refused"/>
    {:else if item.row.kind === "system_notice"}
      {@const text = item.row.noticeText}
      {#snippet noticeWords()}{@render lineWords(text)}{/snippet}
      <ConversationItem icon="model" label={text.startsWith("Chat handover: ") ? "Chat handover" : "Model"}
        preview={text.startsWith("Chat handover: ") ? text.slice(15) : undefined} details={text ? noticeWords : undefined}
        copyText={() => text} data-conversation-row="system_notice"/>
    {:else if item.row.kind === "ticket_created"}
      <TicketLinkRow kind="ticket_created" ticketId={item.row.ticketId} title={item.row.title} />
    {:else if item.row.kind === "manager_created"}
      <ManagerCreatedRow managerId={item.row.managerId} title={item.row.title} />
    {:else if item.row.kind === "manager_setup"}
      <ManagerSetup managerId={item.row.managerId} title={item.row.title} chat />
    {:else if item.row.kind === "package_drafted"}
      <PackageDraftRow managerId={item.row.managerId} title={item.row.title} />
    {:else if item.row.kind === "proposal_filed" || item.row.kind === "proposal_decided"}
      <ProposalRow ticketId={item.row.ticketId} ticketTitle={item.row.ticketTitle} fieldLabel={item.row.fieldLabel} {conversationId} sequence={item.row.sequence}
        opens={item.row.kind === "proposal_filed" && !!item.row.text} decision={item.row.kind === "proposal_decided" ? item.row.decision : null} />
    {:else if item.row.kind === "command_reply"}
      <!-- The backend answered a slash command itself. Its words are kept whole, quiet and
           in the tool voice, because they are the backend's output rather than the agent's. -->
      {@const reply = item.row.replyText}
      <ConversationItem icon="command" label="Command" preview={commandName ?? null} previewLiteral
        detailsOutput={reply} copyText={() => reply} data-conversation-row="command_reply"/>
    {:else if item.row.kind === "turn_ended" && item.row.automaticCompactionResult === "not_compacted"}
      <ConversationItem icon="compact" label={AUTOMATIC_COMPACTION_NOT_CONFIRMED_SENTENCE} data-conversation-row="turn_ended"/>
    {:else if item.row.kind === "turn_ended" && turnEndingStatus(item.row.ending, item.row.errorSummary) !== null}
      <TurnEndingItem createdAt={item.row.createdAt} status={turnEndingStatus(item.row.ending, item.row.errorSummary, null, item.row.savedSessionMissing)!} data-conversation-row="turn_ended"/>
    {:else if item.row.kind === "turn_stopped"}
      <TurnEndingItem status={TURN_STOPPED_STATUS} data-conversation-row="turn_stopped"/>
    {/if}
  {/each}
</div>

<style>
  .c2-transcript { display: contents; }
  .chat-a { position: relative; }
  .c2-line-words { white-space: pre-wrap; }
</style>
