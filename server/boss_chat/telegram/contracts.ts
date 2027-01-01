import type { CardForm } from '../place.ts';

/** What Settings shows. Times are Unix seconds. */
export type TelegramState =
  | { state: 'not_connected' }
  /** The link in `open_telegram` holds the one-time code. */
  | { state: 'waiting_for_code'; ends_at: number; bot_name: string; open_telegram: string }
  | { state: 'connected'; bot_name: string }
  | { state: 'no_connection'; bot_name: string; since: number }
  | { state: 'connect_again'; bot_name: string; reason: 'key_refused' | 'key_needs_value' };
/** The one text that the shared part keeps for Telegram. */
export interface TelegramLink {
  bot: number;
  bot_name: string;
  /** The number of the User's account. It is also the number of the private chat with the bot. */
  account: number;
  /** The forms that the User did not end, oldest first, sealed because an answer can be a key. */
  sealed_forms?: string;
  /** The questions of forms and the replies to them, also of forms that are over. */
  form_messages?: number[];
  /** The newest update whose work is done. Telegram gives it again if the home stops before the next request. */
  settled_update?: number;
}
/** Telegram has no forms, so the bot asks one thing after the other. */
export interface OpenForm {
  /** The question that stands in the chat now. Null until Telegram says its number. */
  message_id: number | null;
  /** The newest message of a form before this question. The question has a higher number. */
  asked_after: number;
  card_id: string;
  button_id: string;
  form: CardForm;
  field: number;
  asks: 'choice' | 'words' | 'maybe_words';
  values: Record<string, SavedValue>;
  /** Each question of this form and each reply to it, with its field. */
  messages: Record<number, string>;
}
export interface SavedValue {
  chosen: string[];
  words: string;
  files: TelegramFile[];
}
export interface TelegramFile {
  file_id: string;
  name: string;
  size?: number;
  voice?: string;
}
interface Media {
  file_id: string;
  file_unique_id?: string;
  file_size?: number;
  file_name?: string;
  mime_type?: string;
}
export interface TelegramMessage {
  message_id: number;
  date: number;
  edit_date?: number;
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  caption?: string;
  forward_origin?: unknown;
  reply_to_message?: { message_id: number; from?: { id: number }; text?: string };
  /** Several files that the User sends at once come as messages with the same ID here. */
  media_group_id?: string;
  /** The same picture in several sizes, smallest first. */
  photo?: Media[];
  document?: Media;
  voice?: Media;
  audio?: Media;
  video?: Media;
  video_note?: Media;
  animation?: Media;
  sticker?: Media & { is_animated?: boolean; is_video?: boolean };
  contact?: { phone_number: string; first_name: string; last_name?: string };
  location?: { latitude: number; longitude: number };
  venue?: { title: string; address: string };
}
export interface TelegramPress {
  id: string;
  from: { id: number };
  data?: string;
  message?: { message_id: number; text?: string };
}
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramPress;
}
