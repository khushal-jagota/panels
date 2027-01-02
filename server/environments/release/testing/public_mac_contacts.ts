import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { mac_installation_paths } from '../../../executor/machine/platform.ts';
import { signed_by_our_team } from '../../../installation/mac_signature.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { MAC_RUNTIME_MESSAGES_HELPER } from '../../../installation/service_definition.ts';

const run = promisify(execFile);

// Only the permission dialog of this helper on the disposable runner.
const dialog = `
tell application "System Events"
  repeat 30 times
      repeat with processName in {"CoreServicesUIAgent", "UserNotificationCenter"}
        if exists process (contents of processName) then
          tell process (contents of processName)
            repeat with w in windows
              set itemsInWindow to entire contents of w
              set dialogText to ""
              repeat with uiItem in itemsInWindow
                if role of uiItem is "AXStaticText" then set dialogText to dialogText & (value of uiItem as text)
              end repeat
              if dialogText contains "Contacts" and (dialogText contains "Regular Staff Messages Helper" or dialogText contains "Panels TypeScript" or dialogText contains "Regular Staff Computer") then
                repeat with uiItem in itemsInWindow
                  if role of uiItem is "AXButton" and name of uiItem is in {"Allow", "Allow Full Access", "OK"} then
                    click uiItem
                    return "Accepted the Contacts request"
                  end if
                end repeat
              end if
            end repeat
          end tell
        end if
      end repeat
    delay 0.4
  end repeat
end tell
return "No matching Contacts dialog"
`;

export async function public_mac_contacts(
  url: string,
  machine_id: string,
  paths: ReturnType<typeof mac_installation_paths>,
  request: boolean,
) {
  const result: { id?: string; allowed?: boolean; dialog?: string; unavailable?: string } = {};
  try {
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
    assert.equal(process.platform, 'darwin');
    const selection = join(paths.state, 'updates/selection.json');
    const runtime = existsSync(selection)
      ? JSON.parse(await readFile(selection, 'utf8')).runtime_path
      : paths.supervisor;
    const separate = join(runtime, MAC_RUNTIME_MESSAGES_HELPER);
    const helper = existsSync(separate)
      ? separate
      : join(runtime, 'launcher', basename(paths.app), 'Contents/Helpers', basename(separate));
    const { stdout } = await run('/usr/bin/plutil', [
      '-extract',
      'CFBundleIdentifier',
      'raw',
      join(helper, 'Contents/Info.plist'),
    ]);
    const id = stdout.trim();
    const names = INSTALLED_NAMES.mac_messages_helper_identifier;
    assert.ok([names.newest, ...names.earlier].includes(id));
    await run('/usr/bin/codesign', ['--verify', '--strict', '-R', signed_by_our_team(id), helper]);
    result.id = id;
    const setup = async (action: string) => {
      const response = await fetch(url + '/api/connections/imessage/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine_id, action }),
        signal: AbortSignal.timeout(60000),
      });
      assert.ok(response.ok, 'Messages setup returned ' + response.status);
      const allowed = (await response.json()).access?.contacts;
      assert.equal(typeof allowed, 'boolean');
      return allowed;
    };
    if (request && !(await setup('status'))) {
      const answer = run('/usr/bin/osascript', ['-e', dialog], { timeout: 18000 }).then(
        (r) => r.stdout.trim(),
        () => 'The hosted Mac could not operate the Contacts dialog',
      );
      await setup('contacts');
      result.dialog = await answer;
    }
    result.allowed = await setup('status');
  } catch (error) {
    result.unavailable = String(error).slice(0, 350);
  }
  return result;
}
