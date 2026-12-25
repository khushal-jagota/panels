import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { run } from '../cli/main.ts';
import * as http from '../cli/http.ts';

// Risk: an agent of a home without an address sends a code that connects nothing. Gap: the Add
// iPhone page has this case, but no command had it.
test('iphone-code makes a picture only when the home has an address', async () => {
  const request = vi.spyOn(http, 'send');
  try {
    const out = join(mkdtempSync(join(tmpdir(), 'iphone-code-')), 'made');
    const make = () =>
      run(['iphone-code', '--out', out], { PLAN_SERVER_URL: 'http://127.0.0.1:19020' });

    request.mockResolvedValue({ home_address: null });
    const none = await make();
    expect(none.stdout).toContain('no Tailscale address');
    expect(none.stdout).not.toContain('regularstaff.com');
    expect(existsSync(out)).toBe(false);

    request.mockResolvedValue({ home_address: 'https://studio.tail0a1b2.ts.net' });
    const made = await make();
    expect(made.stdout).toContain(
      'Link: https://regularstaff.com/connect#studio.tail0a1b2.ts.net\n',
    );
    expect(existsSync(join(out, 'iphone-code.png'))).toBe(true);
  } finally {
    request.mockRestore();
  }
});
