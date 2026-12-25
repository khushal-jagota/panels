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
}
export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  forward_origin?: unknown;
}
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}
