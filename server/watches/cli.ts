import { CLI_COMMAND } from '../cli/command_name.ts';
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { stringify_numeric_json } from '../core/http/numeric_json.ts';
import { emit, fail_validation, json, send } from '../cli/http.ts';
import { read_text_file } from '../cli/input.ts';
import type { WatchDetails, WatchList, WatchSummary, WatchTest } from './contracts.ts';
import { WATCH_GUIDE } from './guide.ts';
import { describe, describe_fault, describe_reads, describe_usage } from './logic/display.ts';
import { fault_for_agent } from './logic/faults.ts';

const POLL_MS = 1000;
/** A look of two minutes, behind other looks. */
const TEST_WAIT_MS = 10 * 60 * 1000;

/** The transport keeps each number as an object. The words here need plain numbers. */
const ask: typeof send = async (...request) =>
  JSON.parse(stringify_numeric_json(await send(...request)));

export function script_summary(row: WatchSummary): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = Date.now() / 1000;
  const fault = describe_fault(row, now, zone);
  const usage = describe_usage(row);
  return [
    `${row.name} · ${row.completed_at != null ? 'Done' : row.on ? 'On' : 'Off'}`,
    '  ' + describe(row, now, zone),
    ...(fault ? ['  ' + fault] : []),
    ...(usage ? ['  ' + usage] : []),
  ].join('\n');
}
function reads_text(reads: WatchTest & { state: 'passed' | 'failed' }): string {
  const counts = Object.values(reads.reads).map(({ name, count }) => `${name} ${count}`);
  const usage = describe_usage(reads);
  return (
    (counts.length ? `  Reads · ${counts.join(', ')}` : '  Reads · none') +
    (usage ? '\n  ' + usage : '')
  );
}
function test_text(name: string, test: WatchTest): string {
  if (test.state === 'waiting' || test.state === 'running') return `Test of ${name} · Not done yet`;
  if (test.state === 'failed')
    return [`Test of ${name} · Failed`, '  ' + fault_for_agent(test.fault), reads_text(test)].join(
      '\n',
    );
  const { would } = test;
  return [
    `Test of ${name} · Good. Nobody was woken, and nothing was saved.`,
    would.news === null
      ? '  On the timer: nothing new.'
      : would.news === 'ticket'
        ? `  On the timer: start the Worker “${would.ticket_title}”.`
        : '  On the timer: wake you with this note.',
    ...(would.note ? ['  ' + would.note.replaceAll('\n', '\n  ')] : []),
    ...(would.finished ? ['  Stop after this check.'] : []),
    reads_text(test),
    `  New memory · ${would.memory}`,
  ].join('\n');
}
export function read_watch_list(inv: Invocation): Promise<WatchList> {
  return ask(inv, 'GET', '/api/watches', inv.values.all ? { params: { all: 1 } } : {});
}
export async function run_watch_command(
  inv: Invocation,
  timing?: Record<string, unknown>,
): Promise<CommandResult> {
  const { values: v } = inv;
  const action = inv.command.path[1];
  const root = '/api/watches';
  if (action === 'guide') return emit({ guide: WATCH_GUIDE }, v.as_json, WATCH_GUIDE);
  if (action === 'list') {
    const { groups, reads } = await read_watch_list(inv);
    const scripts = groups.flatMap((group) =>
      group.scripts.map((row) =>
        v.all ? `${group.manager} · ${script_summary(row)}\n  ID · ${row.id}` : script_summary(row),
      ),
    );
    return emit(
      { groups, reads },
      v.as_json,
      [
        scripts.join('\n') || 'No scripts.',
        [
          'Reads by all scripts that are on',
          ...reads.map((service) => `  ${service.name} · ${describe_reads(service)}`),
          ...(reads.length ? [] : ['  None']),
        ].join('\n'),
      ].join('\n\n'),
    );
  }
  const path = root + '/' + encodeURIComponent(v.name);
  if (action === 'delete') {
    const result = await ask(inv, 'DELETE', path);
    return emit(result, v.as_json, `Deleted · ${v.name}`);
  }
  if (action === 'on' || action === 'off') {
    const row: WatchSummary = await ask(inv, 'POST', path + '/switch', {
      json_body: { on: action === 'on' },
    });
    return emit(row, v.as_json, script_summary(row));
  }
  if (action === 'save' || action === 'create' || action === 'edit') {
    const file = v.file ?? v.script;
    const row: WatchDetails = await ask(inv, 'POST', path, {
      json_body: {
        ...(action === 'save' ? {} : { create: action === 'create' }),
        ...(file == null ? {} : { text: await read_text_file(inv, file) }),
        ...(timing ? { timing } : {}),
        ...(v.every == null ? {} : { every_minutes: v.every }),
      },
    });
    return emit(
      row,
      v.as_json,
      `Saved · ${script_summary(row)}` +
        (row.tested
          ? ''
          : `\n  Test it before it runs: ${CLI_COMMAND} ${inv.command.path[0]} test ${JSON.stringify(v.name)}`),
    );
  }
  if (action === 'show') {
    const row: WatchDetails = await ask(inv, 'GET', path);
    return emit(
      row,
      v.as_json,
      [
        script_summary(row),
        row.tested ? '  This text passed its test.' : '  This text did not pass a test yet.',
        `  Memory · ${json(JSON.parse(row.memory))}`,
        ...(row.test ? [test_text(row.name, row.test)] : []),
        '',
        row.text,
      ].join('\n'),
    );
  }
  let memory: unknown = null;
  if (v.memory != null)
    try {
      memory = JSON.parse(v.memory);
    } catch {
      fail_validation(inv, 'the memory is not valid JSON');
    }
  const asked: WatchTest = await ask(inv, 'POST', path + '/test', { json_body: { memory } });
  let test: WatchTest | null = asked;
  const end = Date.now() + TEST_WAIT_MS;
  while (test?.id === asked.id && (test.state === 'waiting' || test.state === 'running')) {
    if (Date.now() > end) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    ({ test } = (await ask(inv, 'GET', path)) as WatchDetails);
  }
  if (test?.id !== asked.id) fail_validation(inv, 'somebody changed this script during the test');
  const result = emit(test, v.as_json, test_text(v.name, test!));
  return test!.state === 'passed' ? result : { ...result, exit_code: 1 };
}
