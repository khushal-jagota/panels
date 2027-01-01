import type { FormState } from './logic/card.ts';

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
export interface SlackFile {
  id: string;
  name?: string | null;
  title?: string | null;
  size?: number;
  mimetype?: string;
  subtype?: string;
  is_external?: boolean;
  permalink?: string;
  url_private?: string;
  url_private_download?: string;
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
  files?: SlackFile[];
  blocks?: unknown;
  edited?: { user?: string; ts: string };
  /** Previews of links, and messages that the User forwards. */
  attachments?: { is_share?: boolean; text?: string; fallback?: string; files?: SlackFile[] }[];
  metadata?: { event_type?: string; event_payload?: { id?: unknown; part?: unknown } };
}
export interface SlackEvent extends SlackMessage {
  type?: string;
  channel?: string;
  channel_type?: string;
  /** The present message, in an event that says that a message changed. */
  message?: SlackMessage;
}
/** A press on a button, or a form that was sent. */
export interface SlackInteraction {
  type: string;
  user?: { id: string };
  trigger_id?: string;
  actions?: { action_id: string; value?: string }[];
  view?: { private_metadata: string; state: { values: FormState } };
}
/** What the User wrote after `/boss`, in any chat of the workspace. */
export interface SlackCommand {
  user_id: string;
  text?: string;
  trigger_id: string;
  response_url: string;
}
