import { has_update_recipe } from '../../conversation/snapshot/logic/install.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type {
  DriverIconMediaType,
  DriverPresentation,
  DriversResponse,
} from '../../shared/drivers.ts';
import type { CardDriver } from '../../conversation/snapshot/contracts.ts';
import { DEFAULT_BACKEND_INSTANCE_ID } from '../built_in.ts';

export interface DriverIconFile {
  readonly bytes: Buffer;
  readonly media_type: DriverIconMediaType;
  readonly version: string;
}
const MEDIA_TYPES: Readonly<Record<string, DriverIconMediaType>> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const icon_files = new Map<string, DriverIconFile>();

export function driver_icon_file(driver: CardDriver): DriverIconFile {
  const file = driver.client.icon.file;
  let icon = icon_files.get(file.href);
  if (icon === undefined) {
    const media_type = MEDIA_TYPES[/\.[^./]*$/.exec(file.pathname)?.[0] ?? ''];
    if (media_type === undefined)
      throw new Error(`The ${driver.driver_kind} icon is neither SVG nor PNG: ${file.pathname}`);
    const bytes = readFileSync(file);
    const version = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    icon = { bytes, media_type, version };
    icon_files.set(file.href, icon);
  }
  return icon;
}
function driver_presentation(driver: CardDriver): DriverPresentation {
  const icon = driver_icon_file(driver);
  const recipe = driver.manifest.status_recipe;
  return {
    driver_kind: driver.driver_kind,
    label: driver.client.label,
    ...(driver.client.worker_only ? { worker_only: true } : {}),
    ...(driver.client.machine_named ? { machine_named: true } : {}),
    ...(driver.client.account_name ? { account_name: driver.client.account_name } : {}),
    ...(driver.client.first_in_setup ? { first_in_setup: true } : {}),
    ...(driver.client.installed_by_person
      ? { installed_by_person: driver.client.installed_by_person }
      : {}),
    icon: {
      url: `/api/drivers/${encodeURIComponent(driver.driver_kind)}/icon?v=${icon.version}`,
      media_type: icon.media_type,
      monochrome: driver.client.icon.monochrome,
    },
    accent_color: driver.client.accent_color,
    checks_for_updates: driver.client.machine_named === true || has_update_recipe(recipe),
    ...(driver.manifest.sign_out ? { signs_out: true } : {}),
    ...(driver.manifest.sign_out && driver.manifest.removal_sign_out?.ends !== 'every_login'
      ? { provider_can_list_login: true }
      : {}),
    ...(driver.manifest.sign_out_warning
      ? { sign_out_warning: driver.manifest.sign_out_warning }
      : {}),
    ...(driver.manifest.accounts === 'several' ? { several_accounts: true } : {}),
    ...(driver.client.offers_add_account ? { offers_add_account: true } : {}),
  };
}
export function drivers_json(drivers: readonly CardDriver[]): DriversResponse {
  return {
    drivers: drivers.map(driver_presentation),
    default_backend_instance_id: DEFAULT_BACKEND_INSTANCE_ID,
  };
}
