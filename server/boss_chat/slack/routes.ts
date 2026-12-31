import { PlannerError } from '../../core/contracts.ts';
import { settings_routes } from '../settings_routes.ts';
import type { SlackPlace } from './index.ts';

export const slack_routes = (slack: SlackPlace) =>
  settings_routes('slack', 'Slack', {
    state: () => slack.state(),
    connect: async ({ bot_token, app_token }) => {
      if (typeof bot_token !== 'string' || typeof app_token !== 'string')
        throw new PlannerError('validation', 'Slack needs a bot token and an app-level token');
      return slack.connect({ bot_token: bot_token.trim(), app_token: app_token.trim() });
    },
    disconnect: () => slack.disconnect(),
  });
