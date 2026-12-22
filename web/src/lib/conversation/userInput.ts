import { readComposerDraft, textDraft, writeComposerDraft } from "./composerDraft";
import type {
  UserInputAnswers,
  UserInputAttachment,
  UserInputQuestion
} from "./wire";
import { pendingUploadsAsPieces } from "./videoUploads/pieces";
import type { PendingAttachment } from "./videoUploads/contracts";
import { recallDraftVideo } from "./videoUploads/localSends";
import { pendingFilesAsPieces, type PendingConversationFile } from "./pendingFiles";
import { pendingImagesAsPieces, type PendingConversationImage } from "./pendingImages";

export function pendingAnswerAttachments(
  images: readonly PendingConversationImage[],
  files: readonly PendingConversationFile[],
  uploads: readonly PendingAttachment[] = []
): UserInputAttachment[] {
  return [...pendingImagesAsPieces(images), ...pendingFilesAsPieces(files), ...pendingUploadsAsPieces(uploads)].filter(
    (piece): piece is UserInputAttachment => piece.piece === "image" || piece.piece === "file" || piece.piece === "attachment_upload"
  );
}

/** Why an answer cannot go yet, when the agent takes words only and files are attached to it. */
export function filesRefusedNote(
  questions: readonly UserInputQuestion[],
  attachmentsByQuestion: Record<string, readonly UserInputAttachment[]>
): string | null {
  return questions.some((question) => question.text_only && attachmentsByQuestion[question.question_id]?.length)
    ? "This question takes words only. Remove the attached files to answer it."
    : null;
}

export type UserInputDraft = {
  selected: Record<string, string[]>;
  other: Record<string, string>;
};

export function emptyUserInputDraft(): UserInputDraft {
  return { selected: {}, other: {} };
}

export function toggleUserInputChoice(
  draft: UserInputDraft,
  question: UserInputQuestion,
  label: string
): UserInputDraft {
  const current = draft.selected[question.question_id] ?? [];
  const next = question.multi_select
    ? current.includes(label)
      ? current.filter((answer) => answer !== label)
      : [...current, label]
    : [label];
  return {
    selected: { ...draft.selected, [question.question_id]: next },
    other: question.multi_select
      ? draft.other
      : { ...draft.other, [question.question_id]: "" }
  };
}

export function userInputAnswerFor(
  draft: UserInputDraft,
  question: UserInputQuestion
): string[] {
  const selected = draft.selected[question.question_id] ?? [];
  const other = (draft.other[question.question_id] ?? "").trim();
  if (!other) return selected;
  return question.multi_select ? [...selected, other] : [other];
}

export function completeUserInputAnswers(
  draft: UserInputDraft,
  questions: readonly UserInputQuestion[],
  attachmentsByQuestion: Record<string, UserInputAttachment[]> = {}
): UserInputAnswers | null {
  const answers: UserInputAnswers = {};
  for (const question of questions) {
    const given = userInputAnswerFor(draft, question);
    const attachments = attachmentsByQuestion[question.question_id] ?? [];
    if (given.length === 0 && (!question.allow_other || attachments.length === 0)) return null;
    if (attachments.length && (!question.allow_other || question.text_only)) return null;
    answers[question.question_id] = { answers: given, ...(attachments.length ? { attachments } : {}) };
  }
  return answers;
}

/** The option a number key picks in a question (1–9), or null. */
export function userInputOptionForKey(
  question: Pick<UserInputQuestion, "options"> | undefined,
  key: string
): string | null {
  if (!/^[1-9]$/.test(key) || question === undefined) return null;
  return question.options[Number(key) - 1]?.label ?? null;
}

/** The person's own answer, written in the composer while a question waits. The composer is
 *  the one place to type: its words are the "something else" answer to the question on
 *  screen. On a single-answer question they replace a chosen option; on a multi-answer one
 *  they join the chosen ones. Clearing the words takes the own answer back. */
export function withOwnAnswer(
  draft: UserInputDraft,
  question: UserInputQuestion,
  words: string
): UserInputDraft {
  const written = words.trim() !== "";
  return {
    selected: written && !question.multi_select
      ? { ...draft.selected, [question.question_id]: [] }
      : draft.selected,
    other: { ...draft.other, [question.question_id]: words }
  };
}

export type SavedUserInputDraft = {
  /** The message offered as the first answer. A later message must survive the answer. */
  inheritedText?: string;
  requestId: string;
  step: number;
  draft: UserInputDraft;
  attachmentsByQuestion: Record<string, UserInputAttachment[]>;
};
const userInputStorageKey = (conversationId: string, requestId: string) => `structured-answer:${conversationId}:${requestId}`;
export function rememberUserInputDraft(conversationId: string, saved: SavedUserInputDraft): void {
  const attachmentsByQuestion = Object.fromEntries(Object.entries(saved.attachmentsByQuestion).map(([id, pieces]) => [id,
    pieces.filter((piece) => piece.piece === "attachment_upload" || piece.piece === "video_upload")
  ]));
  writeComposerDraft(userInputStorageKey(conversationId, saved.requestId), JSON.stringify({ ...saved, attachmentsByQuestion }));
}
export function recallUserInputDraft(conversationId: string, request: { requestId: string; questions: readonly UserInputQuestion[] }): SavedUserInputDraft | null {
  try {
    const raw = JSON.parse(readComposerDraft(userInputStorageKey(conversationId, request.requestId)));
    if (raw?.requestId !== request.requestId || !raw.draft?.selected || !raw.draft?.other || !raw.attachmentsByQuestion) return null;
    const draft = emptyUserInputDraft();
    const attachmentsByQuestion: Record<string, UserInputAttachment[]> = {};
    for (const question of request.questions) {
      const id = question.question_id;
      draft.selected[id] = Array.isArray(raw.draft.selected[id]) ? raw.draft.selected[id].filter((word: unknown) => typeof word === "string") : [];
      draft.other[id] = typeof raw.draft.other[id] === "string" ? raw.draft.other[id] : "";
      const pieces = raw.attachmentsByQuestion[id];
      attachmentsByQuestion[id] = Array.isArray(pieces) ? pieces.filter((piece) => piece && (piece.piece === "attachment_upload" || piece.piece === "video_upload") && typeof piece.upload_id === "string") : [];
    }
    return { inheritedText: typeof raw.inheritedText === "string" ? raw.inheritedText : undefined,
      requestId: request.requestId, step: Number.isInteger(raw.step) ? Math.max(0, Math.min(raw.step, request.questions.length - 1)) : 0, draft, attachmentsByQuestion };
  } catch { return null; }
}
export function clearUserInputDraft(conversationId: string, requestId: string): void {
  writeComposerDraft(userInputStorageKey(conversationId, requestId), "");
}

/** A file of an answer: as it goes out, or as a draft still holds it. */
type AnswerFile = UserInputAttachment | PendingAttachment;
function fileNames(file: AnswerFile): string[] {
  return ["upload_id" in file ? file.upload_id : undefined, "uploadId" in file ? file.uploadId : undefined,
    "fileKey" in file ? file.fileKey : undefined].filter((name): name is string => typeof name === "string");
}

/** Whether a decline throws away something that the person put into this answer: a choice, words or a
 *  file, on any of its questions. Chat and Review ask first when it does. A message that the question
 *  only borrowed does not count, because it goes back to the box. */
export function declineLosesAnswer(
  questions: readonly UserInputQuestion[],
  draft: UserInputDraft,
  files: readonly AnswerFile[],
  borrowed: { words: string | undefined; files: readonly AnswerFile[] }
): boolean {
  const borrowedFiles = new Set(borrowed.files.flatMap(fileNames));
  return files.some((file) => !fileNames(file).some((name) => borrowedFiles.has(name)))
    || questions.some((question, position) => {
      const words = (draft.other[question.question_id] ?? "").trim();
      return Boolean(draft.selected[question.question_id]?.length)
        || words !== "" && !(position === 0 && words === borrowed.words?.trim());
    });
}

/** A fresh question inherits the current composer draft. A reload restores its exact pager.
 *  A question that takes words only leaves the draft's files alone. */
export function initialUserInputDraft(
  request: { requestId: string; questions: readonly UserInputQuestion[] },
  saved: SavedUserInputDraft | null,
  ownWords: string | null,
  ownAttachments: UserInputAttachment[]
): SavedUserInputDraft {
  if (saved?.requestId === request.requestId) return saved;
  const first = request.questions[0];
  return { requestId: request.requestId, step: 0,
    inheritedText: first?.allow_other && ownWords ? ownWords : undefined,
    draft: first && first.allow_other && ownWords !== null ? withOwnAnswer(emptyUserInputDraft(), first, ownWords) : emptyUserInputDraft(),
    attachmentsByQuestion: first && first.allow_other && !first.text_only && ownAttachments.length ? { [first.question_id]: ownAttachments } : {} };
}

/** Either view can submit a draft that began in the other one. */
export function finishUserInputDraft(
  conversationId: string,
  request: { requestId: string; questions: readonly UserInputQuestion[] },
  answers: UserInputAnswers,
  messageKey: string
): void {
  const saved = recallUserInputDraft(conversationId, request);
  const first = request.questions[0];
  const offered = saved?.inheritedText;
  if (first?.allow_other && offered && answers[first.question_id]?.answers.includes(offered.trim())
    && !first.options.some(option => option.label === offered.trim())) {
    textDraft(messageKey).clearSubmitted(offered);
  }
  clearUserInputDraft(conversationId, request.requestId);
}

/** The uploads an answer carried. They went out, so no draft gets them back. */
export function answeredUploadIds(answers: UserInputAnswers): Set<string> {
  return new Set(Object.values(answers).flatMap((answer) => (answer.attachments ?? [])
    .flatMap((piece) => ("upload_id" in piece && typeof piece.upload_id === "string" ? [piece.upload_id] : []))));
}

/** The box's files that an answer did not carry. */
export function filesNotInAnswer(
  answers: UserInputAnswers,
  images: readonly PendingConversationImage[],
  files: readonly PendingConversationFile[],
  uploads: readonly PendingAttachment[]
): { images: PendingConversationImage[]; files: PendingConversationFile[]; uploads: PendingAttachment[] } {
  const sentPieces = new Set(Object.values(answers).flatMap((answer) => (answer.attachments ?? []).map((piece) => JSON.stringify(piece))));
  const sentUploads = answeredUploadIds(answers);
  return {
    images: images.filter((image) => !sentPieces.has(JSON.stringify(pendingAnswerAttachments([image], [])[0]))),
    files: files.filter((file) => !sentPieces.has(JSON.stringify(pendingAnswerAttachments([], [file])[0]))),
    uploads: uploads.filter((upload) => !(upload.uploadId && sentUploads.has(upload.uploadId)))
  };
}

/** Whether two records are one file. Two different files can carry the same local number. */
function sameUpload(one: PendingAttachment, other: PendingAttachment): boolean {
  if (one.fileKey !== undefined && other.fileKey !== undefined) return one.fileKey === other.fileKey;
  if (one.uploadId !== undefined && other.uploadId !== undefined) return one.uploadId === other.uploadId;
  return one.fileKey === other.fileKey && one.uploadId === other.uploadId && one.id === other.id && one.fileName === other.fileName;
}

/** The held files and those of `more` that they lack, each once and with its own local number. */
export function withMissingUploads(held: PendingAttachment[], more: readonly PendingAttachment[]): PendingAttachment[] {
  const all = [...held];
  for (const file of more) {
    if (all.some((each) => sameUpload(each, file))) continue;
    all.push(all.some((each) => each.id === file.id) ? { ...file, id: Math.max(...all.map((each) => each.id), ...more.map((each) => each.id)) + 1 } : file);
  }
  return all.length === held.length ? held : all;
}

/** An unsent message's held files after Edit gave that message another one. The message's stored draft can
 *  also list a file of an answer, so only a file that Edit put there is added. */
export function withFilesFromEdit(held: PendingAttachment[], messageDraft: readonly PendingAttachment[]): PendingAttachment[] {
  return withMissingUploads(held, messageDraft.filter((file) => file.restoredByEdit));
}

/** Pending file metadata uses the existing upload draft store, under its exact answer. */
export const userInputUploadDraftKey = (composerKey: string, conversationId: string, requestId: string, questionId: string): string =>
  `${composerKey}:conversation:${conversationId}:answer:${requestId}:${questionId}`;

/** The files that Review attached to an answer, in the same store. */
export const reviewUploadDraftKey = (conversationId: string, requestId: string, questionId: string): string =>
  `answer:${conversationId}:${requestId}:${questionId}`;

/** The files of the message that a question borrowed the box from, in the same store. */
export const followUpUploadDraftKey = (composerKey: string, requestId: string): string => `${composerKey}:follow-up:${requestId}`;

/** The files that either view saved for an answer. Neither view draws the files of the other one. */
export function savedAnswerFiles(
  composerKey: string,
  conversationId: string,
  request: { requestId: string; questions: readonly UserInputQuestion[] }
): PendingAttachment[] {
  return request.questions.flatMap(({ question_id }) => [
    ...recallDraftVideo(userInputUploadDraftKey(composerKey, conversationId, request.requestId, question_id)),
    ...recallDraftVideo(reviewUploadDraftKey(conversationId, request.requestId, question_id))
  ]);
}
