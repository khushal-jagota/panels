import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { QUOTA_EXHAUSTED_TEXT, watch_antigravity_prompt_outcome } from './turn_outcome.ts';

const SESSION = 'd054a0e0-e154-41e0-8aa7-38cef63181da';
let home: string;
let database: BetterSqlite3.Database;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-turn-outcome-'));
  const conversations = join(home, 'antigravity-cli', 'conversations');
  mkdirSync(conversations, { recursive: true });
  database = new BetterSqlite3(join(conversations, `${SESSION}.db`));
  database.exec(
    'CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status, has_subtrajectory, ' +
      'metadata blob, error_details blob, permissions blob, task_details blob, render_info blob, ' +
      'step_payload blob, step_format)',
  );
});
afterEach(() => {
  database.close();
  rmSync(home, { recursive: true, force: true });
});
const add_step = (type: number, payload: string) =>
  database
    .prepare('INSERT INTO steps (step_type, step_payload) VALUES (?, ?)')
    .run(type, Buffer.concat([Buffer.from([0x0a, 0x80, 0x01]), Buffer.from(payload)]));

// A protobuf length-delimited field, as agy saves its steps.
const field = (number: number, value: string | Buffer): Buffer => {
  const bytes = Buffer.from(value);
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(n >> 7)]);
  return Buffer.concat([Buffer.from([...varint(number * 8 + 2), ...varint(bytes.length)]), bytes]);
};

// Risk: an earlier turn's error fails a later healthy turn, or an API error ending in end_turn
// reads as success,
// or an error that agy 1.6 saves without the old sentence loses its reason.
test('only a new error step fails the turn, with the API message or the quota text', async () => {
  add_step(17, 'Error 400, Message: An old failure., Status: INVALID_ARGUMENT, Details: []');
  const quiet = watch_antigravity_prompt_outcome(home, SESSION);
  expect(await quiet.failure()).toBeNull();
  add_step(15, 'a planner response');
  expect(await quiet.failure()).toBeNull();

  const failed = watch_antigravity_prompt_outcome(home, SESSION);
  add_step(
    17,
    'Error 503, Message: The model is overloaded. Please try again later., Status: UNAVAILABLE, Details: []\ngoroutine 1 [running]:',
  );
  expect(await failed.failure()).toEqual({
    text: 'The model is overloaded. Please try again later.',
    account_limit: null,
  });

  const exhausted = watch_antigravity_prompt_outcome(home, SESSION);
  add_step(
    17,
    'Error 429, Message: Quota exhausted for test model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[quotaResetDelay:3600s] reason:QUOTA_EXHAUSTED]]',
  );
  expect(await exhausted.failure()).toEqual({
    text: QUOTA_EXHAUSTED_TEXT,
    account_limit: { resets_at: null, this_model_only: false },
  });

  // The format of agy 1.6.4, with invented values.
  for (const [message, this_model_only] of [
    ['Individual quota reached. Please upgrade your subscription.', false],
    ['Third-party quota reached. Please switch to Sample models or upgrade.', true],
  ] as const) {
    const current = watch_antigravity_prompt_outcome(home, SESSION);
    const error = {
      code: 429,
      details: [
        {
          metadata: { quotaResetTimeStamp: '2026-12-26T14:00:00Z' },
          reason: 'QUOTA_EXHAUSTED',
        },
      ],
      message,
    };
    add_step(
      17,
      `RESOURCE_EXHAUSTED (code 429): ${message}\n${JSON.stringify({ error }, null, 2)}`,
    );
    expect(await current.failure()).toEqual({
      text: QUOTA_EXHAUSTED_TEXT,
      account_limit: { resets_at: '2026-12-26T14:00:00.000Z', this_model_only },
    });
  }

  const refused = watch_antigravity_prompt_outcome(home, SESSION);
  add_step(
    17,
    'Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com reason:API_KEY_INVALID]]',
  );
  expect(await refused.failure()).toMatchObject({
    text: 'Antigravity needs a new key.',
    sign_in_refused: true,
  });
  const failure_of = async (payload: Buffer) => {
    const watch = watch_antigravity_prompt_outcome(home, SESSION);
    database.prepare('INSERT INTO steps (step_type, step_payload) VALUES (17, ?)').run(payload);
    return (await watch.failure())?.text;
  };
  const line = 'UNAVAILABLE (code 503): The sample service is unavailable.';
  const step = (error: Buffer) => field(24, field(3, error));
  expect(await failure_of(step(field(2, line)))).toBe(line);
  const general = 'Antigravity stopped this turn because of an error.';
  expect(await failure_of(step(field(2, ' ')))).toBe(general);
  expect(await failure_of(step(field(7, line)))).toBe(general);
  expect(await failure_of(Buffer.from('not a protobuf step'))).toBe(general);
});
