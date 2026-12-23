import type { DriverClientDefinition } from '../core/client.ts';

export const codex_client: DriverClientDefinition = {
  label: 'Codex',
  account_name: 'ChatGPT',
  icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
  accent_color: '#e6e6e6',
};
