import type { DriverClientDefinition } from '../core/client.ts';

export const claude_client: DriverClientDefinition = {
  label: 'Claude',
  account_name: 'Claude',
  first_in_setup: true,
  switches_chat_account: true,
  offers_add_account: true,
  icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
  accent_color: '#d97757',
};
