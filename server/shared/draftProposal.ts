/** A proposal that is a message ready to go out. The User sends it from the card. */

/** `about@example.com` with the name that the writer gave, if there is one. */
export interface MailPerson {
  readonly name: string | null;
  readonly address: string;
}
export interface EmailDraft {
  readonly kind: 'email';
  /** Null when the account shows no address. */
  readonly from: MailPerson | null;
  readonly to: readonly MailPerson[];
  readonly cc: readonly MailPerson[];
  readonly bcc: readonly MailPerson[];
  readonly subject: string;
  readonly body: string;
  /** `index` names the file in the address that opens it. */
  readonly files: readonly {
    readonly index: number;
    readonly name: string;
    readonly byte_count: number;
  }[];
  readonly is_reply: boolean;
  /** All other fields that go out, so nothing is hidden. */
  readonly other: readonly { readonly name: string; readonly value: string }[];
}
/** What the card draws. A new kind of message adds its type here. */
export type DraftContent = EmailDraft;

/** Why a press on Send does nothing now. The draft stays. */
export type DraftBlockKind = 'signed_out' | 'off' | 'checking';
export type DraftState =
  | 'waits'
  | 'sending'
  | 'sent'
  /** The service refused it, or nothing left the home. It surely did not go out. */
  | 'failed'
  /** It possibly went out. */
  | 'unknown'
  /** Its account changed before the User sent it. It did not go out. */
  | 'ended'
  | 'dropped';

export interface DraftProposalView {
  readonly card_id: string;
  readonly state: DraftState;
  /** Why it failed or ended. */
  readonly reason: string | null;
  /** Null for a sent message when only the User said that it went out. */
  readonly sent_at: number | null;
  /** What the User wrote with the last press. */
  readonly note: string | null;
  readonly block: { readonly kind: DraftBlockKind; readonly reason: string } | null;
  readonly account: {
    readonly id: string;
    readonly service: string;
    readonly service_name: string;
  };
  readonly content: DraftContent;
}
/** The message that a reply answers. */
export interface EarlierMessage {
  readonly from: string;
  readonly at: string | null;
  readonly text: string;
}
