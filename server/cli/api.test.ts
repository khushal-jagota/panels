import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
  KEPT_IDENTITY_FILE,
  keep_identity,
  with_kept_identity,
} from '../agent_identity/kept_identity.ts';
import { run } from './main.ts';
import * as http from './http.ts';

test('CLI authentication never substitutes role claims for a missing launch token', () => {
  expect(http.authentication_headers({})).toEqual({});
  expect(http.authentication_headers({ REGULAR_STAFF_ACTOR: 'chief' })).toEqual({
    Authorization: 'Bearer unidentified',
  });
  expect(http.authentication_headers({ PLAN_LAUNCH_TOKEN: ' ' })).toEqual({
    Authorization: 'Bearer unidentified',
  });
  expect(
    http.authentication_headers({
      PLAN_LAUNCH_TOKEN: ' private-token ',
      REGULAR_STAFF_ACTOR: 'worker',
      REGULAR_STAFF_TICKET_ID: 't_fake',
    }),
  ).toEqual({ Authorization: 'Bearer private-token' });

  // A helper of an agent program has only the home variable of its conversation.
  const home = mkdtempSync(join(tmpdir(), 'identity-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, KEPT_IDENTITY_FILE);
  const helper = { HOME: '/nowhere', AGENT_HOME: home };
  const headers = (env: NodeJS.ProcessEnv) => http.authentication_headers(with_kept_identity(env));
  expect(headers(helper)).toEqual({});
  keep_identity(home, {
    PLAN_LAUNCH_TOKEN: 'kept-token',
    REGULAR_STAFF_TICKET_ID: 't_kept',
    PATH: 'other',
  });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const blocked = join(home, 'blocked');
  mkdirSync(blocked, { mode: 0 });
  try {
    for (const folder of [blocked, join(home, 'missing')]) {
      const first = { XDG_CONFIG_HOME: folder };
      expect(with_kept_identity(first)).toBe(first);
      expect(with_kept_identity({ ...first, ...helper })).toEqual({
        ...first,
        ...helper,
        PLAN_LAUNCH_TOKEN: 'kept-token',
        REGULAR_STAFF_TICKET_ID: 't_kept',
      });
    }
  } finally {
    chmodSync(blocked, 0o700);
  }
  expect(headers({ ...helper, PLAN_LAUNCH_TOKEN: 'own' })).toEqual({
    Authorization: 'Bearer own',
  });
  for (const damaged of ['{', 'null', '{}']) {
    writeFileSync(file, damaged);
    expect(headers(helper), damaged).toEqual({ Authorization: 'Bearer unidentified' });
  }
});

test('api sends parsed stdin JSON through shared transport and rejects malformed input', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue({ recap: 'Ready' });
  const environment = { PLAN_LAUNCH_TOKEN: 'synthetic-token' };
  try {
    const reply = await run(
      ['api', 'patch', '/api/managers/chief', '--input-json', '-', '--json'],
      environment,
      async () => Buffer.from('{"recap":"Ready"}'),
    );
    expect(reply).toEqual({ exit_code: 0, stdout: '{"recap":"Ready"}\n', stderr: '' });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ environment: expect.objectContaining(environment) }),
      'PATCH',
      '/api/managers/chief',
      { json_body: { recap: 'Ready' } },
    );
    request.mockClear();
    const invalid = await run(
      ['api', 'PATCH', '/api/no-write', '--input-json', '-', '--json'],
      environment,
      async () => Buffer.from('{invalid'),
    );
    expect(invalid.exit_code).toBe(1);
    expect(JSON.parse(invalid.stderr).error.code).toBe('validation');
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});
