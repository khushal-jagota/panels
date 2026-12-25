export interface SlackTokens {
  bot_token: string;
  app_token: string;
}
/** What Settings shows. Times are Unix seconds. */
export type SlackState =
  /** `cannot_post`: Slack refused the first post, for example because the tokens are of two apps. */
  | { state: 'not_connected'; problem?: 'cannot_post' }
  | {
      state: 'waiting_for_code';
      code: string;
      ends_at: number;
      team_name: string;
      open_slack: string;
    }
  | { state: 'connected'; team_name: string }
  | { state: 'no_connection'; team_name: string; since: number }
  | {
      state: 'connect_again';
      team_name: string;
      reason: 'key_refused' | 'key_needs_value' | 'other_workspace';
    };
/** The one text that the shared part keeps for Slack. The times are those of Slack. */
export interface SlackLink {
  team: string;
  team_name: string;
  bot: string;
  member: string;
  chat: string;
  /** The time of the message with the code. Nothing before it is for The Boss. */
  linked: string;
  settled: string;
  /** The present answer, and a time before its first part. */
  answer: { id: string; since: string } | null;
}
/** A message as an event and as the read-back give it. */
export interface SlackMessage {
  ts: string;
  user?: string;
  text?: string;
  subtype?: string;
  thread_ts?: string;
  client_msg_id?: string;
  app_id?: string | null;
  bot_id?: string | null;
  files?: unknown[];
  edited?: unknown;
  /** Previews of links, and messages that the User forwards. */
  attachments?: { is_share?: boolean }[];
  metadata?: { event_type?: string; event_payload?: { id?: unknown; part?: unknown } };
}
export interface SlackEvent extends SlackMessage {
  type?: string;
  channel?: string;
  channel_type?: string;
}
