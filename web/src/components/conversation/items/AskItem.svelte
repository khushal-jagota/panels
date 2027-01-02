<script lang="ts" module>
  import { USER_ANSWER, USER_PERMISSION } from "../../../../../server/tickets/logic/status_presentation";
  import { sessionAnswer } from "../../../../../server/shared/connection_answers";
  import type { PermissionAskOption } from "../../../lib/conversation/wire";

  export function permissionAnswerLabel(options: readonly PermissionAskOption[], answeredLabel: string | null): string {
    if (answeredLabel === null) return "Permission answered";
    const session = sessionAnswer(answeredLabel);
    if (session) return session;
    const kind = options.find((option) => option.label === answeredLabel)?.option_kind ?? null;
    if (kind === "allow_once") return "Permission allowed once";
    if (kind === "allow_always") return "Permission always allowed";
    if (kind === "reject_once") return "Permission denied";
    if (kind === "reject_always") return "Permission always denied";
    if (kind === null) {
      const label = answeredLabel.trim().toLowerCase();
      if (label === "allow once" || label === "allow") return "Permission allowed once";
      if (label === "always allow") return "Permission always allowed";
      if (label === "deny" || label === "reject") return "Permission denied";
    }
    return `Permission: ${answeredLabel}`;
  }
</script>

<script lang="ts">
  import LinkedText from "../../LinkedText.svelte";
  import { copyToClipboard } from "../../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../../lib/copiedMark";
  import ItemIcon from "./ItemIcon.svelte";
  import PermissionDetail from "../PermissionDetail.svelte";
  import PermissionCard from "../../PermissionCard.svelte";
  import { visible } from "../../../lib/conversation/connectionCard";
  import ConversationItem from "./ConversationItem.svelte";
  import MessagePieces from "../MessagePieces.svelte";
  import { askDeadSentence, type TranscriptRow } from "../../../lib/conversation/transcript";
  import { readableConversationDetail } from "../../../lib/conversation/conversationDetail";

  type AskRow = Extract<TranscriptRow, { kind: "permission_ask" } | { kind: "user_input" }>;

  let {
    row,
    conversationId,
    activityUncertain = false,
    destinationName = undefined
  }: {
    row: AskRow;
    conversationId: string;
    activityUncertain?: boolean;
    destinationName?: string;
  } = $props();

  const machine = $derived(destinationName ?? "the machine");
  const waiting = $derived(row.state === "live" && !row.answerFate);


  const preview = $derived.by(() => {
    if (row.kind === "permission_ask") return row.title;
    if (row.questions.length === 0) return null;
    return row.questions.length === 1 ? row.questions[0]!.question : `${row.questions.length} questions`;
  });

  const label = $derived.by(() => {
    if (waiting) return row.kind === "permission_ask" ? USER_PERMISSION : USER_ANSWER;
    if (row.kind === "permission_ask") {
      if (row.state === "dead") return "Permission expired";
      if (row.answeredBy === "time_limit") return "Permission denied, no answer in one minute";
      const answered = permissionAnswerLabel(row.options, row.answeredOptionLabel);
      return row.answeredBy ? `${answered} by Dangerous mode` : answered;
    }
    if (row.state === "dead") return "Question expired";
    if (row.state === "failed") return "Question failed";
    if (row.state === "declined") return "Question declined";
    return "Question answered";
  });

  const ended = $derived.by(() => {
    if (waiting) return activityUncertain ? `Availability on ${machine} unknown` : null;
    if (row.answerFate === "saved") return "Not delivered yet";
    if (row.answerFate === "unconfirmed") return "Not confirmed";
    return null;
  });

  const given = $derived(row.state === "declined" ? "Decline" : "Answer");
  const fateSentence = $derived(
    row.answerFate === "saved" ? `${given} saved at home; delivery to ${machine} is pending.`
      : row.answerFate === "unconfirmed" ? `${given} was saved; application on ${machine} is unconfirmed.`
      : null
  );

  const deadSentence = $derived.by(() => {
    if (row.state !== "dead" || row.deadReason !== "no_ending_recorded") return null;
    const sentence = askDeadSentence(row.deadReason);
    return `${sentence[0]!.toUpperCase()}${sentence.slice(1)}.`;
  });

  const failure = $derived(row.kind === "user_input" && row.state === "failed"
    ? row.failureDetail ?? "The answer could not be delivered."
    : null);

  let copied = $state(false);
  $effect(() => {
    if (!copied) return;
    const timer = setTimeout(() => copied = false, COPIED_MARK_MS);
    return () => clearTimeout(timer);
  });
  const command = $derived(row.kind === "permission_ask" ? readableConversationDetail(row.detail) : null);
  const answers = $derived(row.kind === "user_input" && row.state === "answered" ? row.answers : null);
  const words = $derived([deadSentence, failure, fateSentence].filter((line): line is string => line !== null));

  const asked = $derived(answers === null && row.kind === "user_input" ? row.questions : []);
</script>

{#snippet record()}
  {#if answers && row.kind === "user_input"}
    <div data-conversation-user-input-answers>
      {#each row.questions as question (question.question_id)}
        {@const answer = answers[question.question_id]}
        <div class="cv-ask-answer">
          <span><LinkedText text={question.header || question.question} /></span>{#if answer?.answers.length}{" "}<span class="cv-ask-given"><LinkedText text={answer.answers.join(", ")} /></span>{/if}
          {#if answer?.attachments?.length}<MessagePieces content={answer.attachments} {conversationId} />{/if}
        </div>
      {/each}
    </div>
  {/if}
  {#each words as line (line)}<div>{line}</div>{/each}
{/snippet}

{#snippet details()}
  {#each asked as question (question.question_id)}<div class="cv-item-words"><LinkedText text={question.question} /></div>{/each}
  {#if answers !== null || words.length > 0}<div class="cv-item-words">{@render record()}</div>{/if}
  {#if command !== null && row.kind === "permission_ask"}
    <PermissionDetail title={row.title} detail={command} />
    <button type="button" class="copy" aria-label={copied ? "Copied" : "Copy"} data-conversation-item-copy
      onclick={async () => { copied = await copyToClipboard(command ?? ""); }}>
      <ItemIcon name={copied ? "check" : "copy"} size={14} />
    </button>
  {/if}
{/snippet}

{#if row.kind === "permission_ask"}
  <PermissionCard linked title={visible(row.title)} subtitle={row.reason && visible(row.reason)}
    result={waiting ? null : label} request={command || words.length ? details : undefined}
    data-conversation-row={row.kind} data-conversation-ask-state={row.state}>
    {#snippet aside()}{#if ended}<span>{ended}</span>{/if}{/snippet}
  </PermissionCard>
{:else}
<ConversationItem
  icon="question"
  status={waiting ? "waiting" : "done"}
  turning={!activityUncertain}
  {label}
  {preview}
  {ended}
  failed={failure !== null}
  {details}
  data-conversation-row={row.kind}
  data-conversation-user-input-state={row.kind === "user_input" ? row.state : undefined}
/>
{/if}

<style>
  .copy { justify-self:end; padding:4px; border:0; background:none; cursor:pointer; color:var(--tone-secondary); }
  .cv-ask-given { margin-inline-start: var(--cv-s2); color: var(--cv-t2); }
  .cv-ask-answer + .cv-ask-answer { margin-top: var(--cv-s1); }
</style>
