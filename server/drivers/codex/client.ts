import type { DriverClientDefinition } from '../core/client.ts';

export const codex_client: DriverClientDefinition = {
  label: 'Codex',
  account_name: 'ChatGPT',
  first_in_setup: true,
  switches_chat_account: true,
  offers_add_account: true,
  icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
  accent_color: '#e6e6e6',
};
