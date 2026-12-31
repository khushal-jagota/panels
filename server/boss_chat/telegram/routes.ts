import { PlannerError } from '../../core/contracts.ts';
import { settings_routes } from '../settings_routes.ts';
import type { TelegramPlace } from './index.ts';

export const telegram_routes = (telegram: TelegramPlace) =>
  settings_routes('telegram', 'Telegram', {
    state: () => telegram.state(),
    connect: async ({ token }) => {
      if (typeof token !== 'string')
        throw new PlannerError('validation', 'Telegram needs the key of the bot');
      return telegram.connect(token.trim());
    },
    disconnect: () => telegram.disconnect(),
  });
