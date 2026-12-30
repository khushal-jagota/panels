/** Mirrors server/conversation/attachment_uploads/contracts.ts. File bytes never enter JSON sends. */
export type UploadDestination = {
  kind: "chief" | "manager" | "ticket" | "conversation";
  id: string;
  expected_conversation_id: string | null;
};
export type AttachmentUploadStatus = {
  upload_id: string;
  destination: UploadDestination;
  filename: string;
  byte_count: number;
  received_bytes: number;
  state: "reserved" | "transferring" | "ready" | "admitted" | "linked" | "failed" | "cancelled";
  media_type: string | null;
  expires_at: number;
  error: string | null;
  /** Why a ready video is only a plain file. A server from before this field leaves it out. */
  notice?: string | null;
};
export type AttachmentUploadAdapter = {
  reserve(destination: UploadDestination, file: File, signal: AbortSignal): Promise<AttachmentUploadStatus>;
  transfer(uploadId: string, file: File, signal: AbortSignal, progress: (bytes: number) => void): Promise<AttachmentUploadStatus>;
  /** Copy a file that a conversation keeps into a new ready upload, on the server. */
  copy(destination: UploadDestination, stored: { conversationId: string; storedFileId: string; fileName: string }): Promise<AttachmentUploadStatus>;
  status(uploadId: string): Promise<AttachmentUploadStatus>;
  cancel(uploadId: string): Promise<void>;
};
/** A file of any type on its way through an upload. */
export type PendingAttachment = {
  /** Stable when a composer reuses numeric ids or a file name. */
  fileKey?: string;
  id: number;
  fileName: string;
  byteCount: number;
  mediaType: string;
  destination: UploadDestination;
  uploadId?: string;
  /** A local picture can still be cropped. Only the sent-message ledger starts it. */
  phase: "local" | "uploading" | "validating" | "ready" | "failed" | "interrupted";
  receivedBytes: number;
  error?: string;
  /** Why a ready video is only a plain file, and what the person can do. */
  notice?: string;
  /** Memory only: never included by the persistence serializer. */
  file?: File;
  /** Raster preview. A `blob:` address is never persisted. */
  previewUrl?: string;
  /** Video for the sent message's first frame. A `blob:` address is never persisted. */
  localVideoUrl?: string;
  /** A picture's or video's size as this browser shows it, read from the file at attach
   *  time. It goes out with the upload piece, so the sent message keeps this box. */
  width?: number;
  height?: number;
};
export type ComposerSendContext = {
  queueWhilePending?: boolean;
  messageId: string;
  sentAtUnixMilliseconds?: number;
  expectedConversationId: string | null;
  destination?: UploadDestination;
  /** Files still on their way, sent as upload pieces once they are ready. */
  uploads?: PendingAttachment[];
  /** The composer state the send came from, so Edit can put it back. */
  attempt?: import("../../../components/conversation/composer/draftTransaction").ComposerSendAttempt;
  /** The page that the message answers. Home takes one answer for each page. */
  answers?: Pick<import("../wire").OwnerSendBody, "answers_page" | "answers_pages" | "owner_finished_sequences" | "owner_read_through_sequence">;
};
