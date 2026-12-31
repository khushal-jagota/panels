import type { Clock } from '../../core/clock.ts';
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import type { CredentialRequestOperations, SavedKeys } from '../../connections/keys/index.ts';
import type { ConnectionOperations } from '../../connections/service.ts';
import type { SqliteProcessConversationSystem } from '../../conversation/system.ts';
import type { AppControls } from '../app.ts';
import type { CardButton, FormValues, PlaceCard, Pressed } from '../place.ts';

/** What a card is about. The row of the card holds it. */
export type CardSource =
  | { readonly kind: 'permission' | 'user_input'; conversation_id: string; request_id: string }
  | { readonly kind: 'connection_card'; conversation_id: string; id: string }
  | { readonly kind: 'credential_request'; conversation_id: string; id: string }
  | { readonly kind: 'proposal'; ticket_id: string; field: string; proposal_id: number }
  /** A message of a Worker or a Manager that asks the User something. */
  | { readonly kind: 'message'; conversation_id: string; sequence: number }
  /** The claims of the night that wait, up to this newest one. */
  | { readonly kind: 'claims'; newest: number }
  /** One page of the menu. `id` names what the page is about. */
  | { readonly kind: 'page'; page: PageName; id?: string }
  /** A message of the User that waits for The Boss. */
  | { readonly kind: 'held_message'; conversation_id: string; message_id: string }
  | {
      readonly kind: 'not_delivered';
      conversation_id: string;
      message_id: string;
      sequence: number;
      /** False while nobody knows if The Boss got it. */
      refused: boolean;
    }
  /** The one line for cards that waited before the User wrote from here. */
  | { readonly kind: 'already_waiting'; identities: readonly string[] };
export type PageName =
  | 'menu'
  | 'new'
  | 'model'
  | 'history'
  | 'conversation'
  | 'usage'
  | 'dangerous'
  | 'machine'
  | 'move'
  | 'look'
  | 'commands';
export type SourceOf<Kind extends CardSource['kind']> = Extract<CardSource, { kind: Kind }>;

export interface WaitingCard {
  readonly identity: string;
  readonly waiting_since: number;
  readonly source: CardSource;
}
export interface CardView extends Omit<PlaceCard, 'id'> {
  /** The card asks nothing, so nothing on it changes later. */
  readonly ends?: true;
}
export interface CardResult {
  readonly text: string;
  /** False while more can follow, such as the outcome of a send. */
  readonly final: boolean;
  /** What the User can still do, such as a new try. */
  readonly buttons?: readonly CardButton[];
}
/** `answered` closes the card with this text. `open` posts these cards. */
export type Answer = Pressed | { readonly answered?: string; readonly open?: CardSource[] };
/** The answers of the app for one kind of card. Each answer goes through the door that the app uses. */
export interface CardKind<Source> {
  view(source: Source): Promise<CardView>;
  /** Null while the card waits for the User. */
  result(sql: ReadSql, source: Source): CardResult | null;
  press(source: Source, button_id: string, values: FormValues | null): Promise<Answer>;
}
export interface CardServices {
  readonly database: Database;
  readonly db_path: string;
  readonly clock: Clock;
  /** Null when the home has no address of its own. */
  readonly origin: string | null;
  readonly core: SqliteProcessConversationSystem;
  readonly connections: ConnectionOperations;
  readonly keys: CredentialRequestOperations;
  readonly saved_keys: SavedKeys;
  readonly app: AppControls;
}
export const DECLINE: CardButton = { id: 'decline', label: 'Decline', look: 'no' };
export const NOT_WAITING: CardResult = { text: 'This does not wait any more.', final: true };
