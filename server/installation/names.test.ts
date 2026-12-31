import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { every_form, INSTALLED_NAMES } from './names.ts';
import type { InstalledName } from './names.ts';

const script = (name: string) =>
  readFileSync(new URL(`../../scripts/${name}`, import.meta.url), 'utf8');

test('each copy of the installed names is equal to the names file', async () => {
  // The app compiles to CommonJS, so the server type check refuses a static import of its file.
  const app_file = new URL('../../desktop/src/installation_names.ts', import.meta.url).href;
  const { INSTALLED_NAMES: app_names } = (await import(app_file)) as {
    INSTALLED_NAMES: Record<string, InstalledName>;
  };
  const table = /^INSTALLED_NAMES: .* = (\{\n[^]*?\n\})$/m.exec(
    script('regular_staff_install.py'),
  )![1]!;
  const command_names = JSON.parse(table) as Record<string, InstalledName>;
  for (const copy of [app_names, command_names]) {
    assert(Object.keys(copy).length > 0);
    for (const [name, value] of Object.entries(copy))
      assert.deepEqual(value, INSTALLED_NAMES[name as keyof typeof INSTALLED_NAMES], name);
  }
  assert.equal(
    /^appId: (.*)$/m.exec(
      readFileSync(new URL('../../desktop/electron-builder.yml', import.meta.url), 'utf8'),
    )?.[1],
    INSTALLED_NAMES.mac_app_identifier.newest,
  );
  const desktop = JSON.parse(
    readFileSync(new URL('../../desktop/package.json', import.meta.url), 'utf8'),
  );
  assert.equal(desktop.productName, INSTALLED_NAMES.linux_app_title.newest);
  const setup = script('regular_staff_server_setup.sh');
  const keep_running = script('regular_staff_keep_running.sh');
  assert.equal(
    /^ *file="\$folder\/(.*)"$/m.exec(keep_running)?.[1],
    INSTALLED_NAMES.linux_protection_file.newest,
  );
  assert.equal(
    /^ *comeback="\/etc\/cron\.d\/(.*)\$uid"$/m.exec(keep_running)?.[1],
    INSTALLED_NAMES.linux_comeback_file_prefix.newest,
  );
  for (const [index, prefix] of ['HOME', 'EARLIER'].entries()) {
    for (const [key, value] of Object.entries({
      USER: every_form(INSTALLED_NAMES.server_account)[index],
      SERVICE: every_form(INSTALLED_NAMES.home_service)[index] + '.service',
      FOLDER: every_form(INSTALLED_NAMES.linux_home_folder)[index],
    }))
      assert(setup.split('\n').includes(prefix + '_' + key + '=' + value));
  }
});
