import type { SlackState, SlackTokens } from "../../../../server/boss_chat/slack/contracts";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

const PATH = "/api/boss-chat/slack";
/** Slack gets 30 seconds for each of the two tokens. */
const CONNECT_LIMIT_MS = 70_000;

export const readBossInSlack = (): Promise<SlackState> => fetchJson(PATH);
export const connectBossInSlack = (tokens: SlackTokens): Promise<SlackState> =>
  mutateJson(PATH, { method: "POST", body: tokens, limitMs: CONNECT_LIMIT_MS });
export const disconnectBossInSlack = (): Promise<SlackState> => mutateJson(PATH, { method: "DELETE" });

export const SLACK_APPS = "https://api.slack.com/apps";
/** Slack opens its page for a new app with these settings filled in. */
export const CREATE_SLACK_APP = `${SLACK_APPS}?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify({
  display_information: { name: "The Boss", description: "Write to The Boss in Regular Staff." },
  features: {
    bot_user: { display_name: "The Boss" },
    app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    slash_commands: [{ command: "/boss", description: "Do in Slack what the app can do", usage_hint: "menu, stop, new, model …", should_escape: false }],
  },
  oauth_config: { scopes: { bot: ["chat:write", "commands", "files:read", "files:write", "im:history", "reactions:write"] } },
  settings: { interactivity: { is_enabled: true }, event_subscriptions: { bot_events: ["message.im"] }, socket_mode_enabled: true },
}))}`;
