<script lang="ts">
  /**
   * It keeps the draft's files under `draftKey`, so a reply keeps its uploads when its card is
   * drawn again.
   */
  import { untrack } from "svelte";
  import Composer from "./Composer.svelte";
  import type { ComposerAttachment } from "./composer/attachments";
  import { byteSizeText } from "../../lib/byteSize";
  import { attachmentUploadAdapter } from "../../lib/conversation/attachmentUploads/adapter";
  import { attachmentTransfersFor, openAttachmentDraft, liveAttachmentDrafts, publishAttachmentDraft } from "../../lib/conversation/attachmentUploads/uploads";
  import type { PendingAttachment, UploadDestination } from "../../lib/conversation/attachmentUploads/contracts";
  import type { PendingConversationFile } from "../../lib/conversation/pendingFiles";
  import { releasePendingImages, type PendingConversationImage } from "../../lib/conversation/pendingImages";
  import type { VoiceCaptureState } from "../../lib/conversation/voiceCapture";

  type Attributes = Record<string, string | boolean | undefined>;

  let {
    value = $bindable(""),
    input = $bindable(null),
    placeholder,
    label,
    disabled = false,
    sentText = null,
    sentAttachmentNames = [],
    held = null,
    inputAttributes = {},
    onkeydown,
    onsubmit,
    draftKey,
    uploadDestination,
    uploads = $bindable([]),
    images = $bindable([]),
    files = $bindable([]),
    intakeBusy = $bindable(false),
    onError,
    attachmentUnavailable,
    attachmentDisabled = false,
    attachmentsHidden = false,
    voice,
    send
  }: {
    value?: string;
    input?: HTMLTextAreaElement | null;
    placeholder: string;
    label?: string;
    disabled?: boolean;
    sentText?: string | null;
    sentAttachmentNames?: readonly string[];
    held?: { box: number; input: number } | null;
    inputAttributes?: Attributes;
    onkeydown?: (event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => void;
    onsubmit?: () => void;
    draftKey?: string;
    uploadDestination: UploadDestination;
    uploads?: PendingAttachment[];
    images?: PendingConversationImage[];
    files?: PendingConversationFile[];
    intakeBusy?: boolean;
    onError?: (error: unknown) => void;
    attachmentUnavailable?: string;
    attachmentDisabled?: boolean;
    attachmentsHidden?: boolean;
    voice?: {
      state: VoiceCaptureState;
      available: boolean;
      start: () => void;
      cancel: () => void;
      stop: () => void;
      retry: () => void;
    };
    send?: {
      label: string;
      title?: string;
      ready: boolean;
      sending?: boolean;
      disabled?: boolean;
      allowWhileIntake?: boolean;
      attributes?: Attributes;
      onclick: () => void;
    };
  } = $props();

  let intakeError = $state("");
  const localKey = $props.id();
  let registryKey = $derived(draftKey ?? localKey);
  $effect(() => {
    if (attachmentsHidden) { uploads = []; return; }
    const key = registryKey;
    const shared = liveAttachmentDrafts.get(key);
    untrack(() => {
      uploads = shared ?? openAttachmentDraft(key, uploads);
      const transfers = attachmentTransfersFor(key, attachmentUploadAdapter);
      for (const attachment of uploads) if (attachment.phase === "validating" && attachment.uploadId) void transfers.validate(attachment);
    });
  });
  $effect(() => { intakeBusy = uploads.some((attachment) => attachment.phase !== "ready"); });

  let attachments = $derived<ComposerAttachment[]>([
    ...images.map((value) => ({ kind: "image" as const, value })),
    ...files.map((value) => ({ kind: "file" as const, value })),
    ...uploads.map((value) => ({ kind: "upload" as const, value }))
  ]);

  function intake(chosen: readonly File[]): void {
    if (chosen.length === 0 || disabled || attachmentDisabled || attachmentsHidden || attachmentUnavailable) return;
    intakeError = "";
    onError?.(null);
    const key = registryKey;
    const transfers = attachmentTransfersFor(key, attachmentUploadAdapter);
    for (const file of chosen) {
      try {
        const current = liveAttachmentDrafts.get(key) ?? uploads;
        let attachment = $state(transfers.create(file, Math.max(0, ...current.map((entry) => entry.id)) + 1, uploadDestination));
        const replaced = current.filter((entry) => (entry.phase === "interrupted" || (entry.phase === "failed" && !entry.file)) && entry.fileName === file.name);
        for (const previous of replaced) transfers.remove(previous);
        const replacement = current.filter((entry) => !replaced.includes(entry));
        publishAttachmentDraft(key, [...replacement, attachment]);
        void transfers.start(attachment);
        void transfers.measure(attachment);
      } catch (problem) {
        intakeError = problem instanceof Error ? problem.message : "The attachment could not be read.";
        onError?.(problem);
      }
    }
  }

  function remove(attachment: ComposerAttachment): void {
    if (attachment.kind === "image") {
      images = images.filter((image) => image.id !== attachment.value.id);
      releasePendingImages([attachment.value]);
    } else if (attachment.kind === "file") {
      files = files.filter((file) => file.id !== attachment.value.id);
    } else {
      attachmentTransfersFor(registryKey, attachmentUploadAdapter).remove(attachment.value);
      publishAttachmentDraft(registryKey, uploads.filter((entry) => entry !== attachment.value));
    }
  }
  let sendRound = $derived.by(() => {
    if (!send) return undefined;
    const { allowWhileIntake, ...round } = send;
    return { ...round, disabled: round.disabled || (intakeBusy && !allowWhileIntake) };
  });
  function uploadProgress(attachment: PendingAttachment): string {
    return attachment.phase === "uploading" ? `Uploading ${Math.floor(attachment.receivedBytes / Math.max(1, attachment.byteCount) * 100)}%`
      : attachment.phase === "validating" ? "Checking file…" : attachment.phase === "ready" ? byteSizeText(attachment.byteCount)
      : attachment.error || "Select the file again.";
  }
</script>

<Composer
  bind:text={value}
  bind:input
  {placeholder}
  {label}
  {inputAttributes}
  boxAttributes={{ "data-composer-draft": "" }}
  {disabled}
  {sentText}
  {sentAttachmentNames}
  {held}
  {attachments}
  attachmentProgress={uploadProgress}
  attachmentsDisabled={attachmentDisabled || attachmentsHidden}
  addHidden={Boolean(attachmentUnavailable) || attachmentsHidden}
  onFiles={intake}
  onRemoveAttachment={remove}
  onRetryAttachment={(attachment) => void attachmentTransfersFor(registryKey, attachmentUploadAdapter).start(attachment)}
  {voice}
  send={sendRound}
  {onsubmit}
  submitBlocked={intakeBusy && !send?.allowWhileIntake}
  {onkeydown}
/>
{#if intakeError}<p class="composer-attachment-note is-error" role="alert" data-composer-attachment-error>{intakeError}</p>{/if}
{#if attachmentUnavailable}<p class="composer-attachment-note" data-composer-attachment-unavailable>{attachmentUnavailable}</p>{/if}

<style>
  .composer-attachment-note { margin: var(--space-1) 0 0; font-size: var(--type-sm); color: var(--tone-secondary); }
  .composer-attachment-note.is-error { color: var(--text-danger, inherit); }
</style>
