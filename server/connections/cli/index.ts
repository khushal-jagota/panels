import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { CLI_TRANSPORT_LIMITS, emit as emit_text, fail_validation, send } from '../../cli/http.ts';
import { emit } from '../../cli/measure_io.ts';
import { read_json_input } from '../../cli/input.ts';
import { settings_for_account } from '../../github/relay/agent_settings.ts';
import type { ConnectionAccount, ConnectionTool } from '../../shared/connections.ts';
import { MAXIMUM_FILE_BYTES, SERVICE_CALL_SECONDS } from '../configuration.ts';
import type { ActionAnswer, SignInAsked } from '../contracts.ts';
import type { FilePartReceived } from '../files/index.ts';
import { FILE_PART_BYTES } from '../../files/contracts.ts';

const PERMISSION_WORDS = {
  none: 'No permissions',
  changes: 'Ask before changes',
  custom: 'Custom',
} as const;
const EFFECT_WORDS = {
  read: 'reads',
  change: 'changes',
  delete: 'deletes',
  unknown: 'does not say',
} as const;

function script_of(inv: Invocation): object | null {
  const path = inv.values.script as string | null;
  if (path === null) return null;
  const script_id = realpathSync(path);
  return {
    script_id,
    name: basename(script_id),
    sha256: createHash('sha256').update(readFileSync(script_id)).digest('hex'),
  };
}
function account_line(account: ConnectionAccount): string {
  return [
    account.account_id,
    account.service,
    account.name ?? '-',
    account.state === 'active' ? PERMISSION_WORDS[account.permission] : 'Signed out',
  ].join('\t');
}
async function run(inv: Invocation, tool: string | null): Promise<CommandResult> {
  const input = await read_json_input(inv, tool === null ? 'request' : 'tool input');
  const answer = (await send(inv, 'POST', '/api/connections/run', {
    json_body: { account: inv.values.account, tool, input, script: script_of(inv) },
    transport_limits: { ...CLI_TRANSPORT_LIMITS, read_ms: SERVICE_CALL_SECONDS * 1000 },
  })) as ActionAnswer;
  if (answer.state === 'failed') return { ...emit(answer, inv), exit_code: 1 };
  if (answer.state === 'done') return emit(inv.values.as_json ? answer : answer.result, inv);
  return emit_text(
    answer,
    inv.values.as_json,
    `The User must allow this. Card ${answer.card_id} waits in the chat. ` +
      (inv.values.script
        ? 'After the answer you get a message. Then run the script again.'
        : 'After the answer, Regular Staff does it one time and sends you the result. Do not send it again.'),
  );
}
/** Runs `git` or `gh` with one GitHub account, when a home has more than one. */
async function run_as(inv: Invocation): Promise<CommandResult> {
  const [program, ...args] = inv.values.program as string[];
  if (!program) fail_validation(inv, 'give the command after --');
  const folder = await mkdtemp(join(tmpdir(), 'panels-github-account-'));
  try {
    const settings = await settings_for_account(process.env, inv.values.account, folder);
    if (settings === null)
      fail_validation(inv, 'only an agent of Regular Staff can use a GitHub account this way');
    const child = spawn(program!, args, {
      stdio: 'inherit',
      env: { ...process.env, ...settings },
    });
    const exit_code = await new Promise<number>((resolve, reject) => {
      child.once('error', (error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? resolve(127) : reject(error),
      );
      child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal!]));
    });
    return {
      stdout: '',
      stderr: exit_code === 127 ? `${program} was not found.\n` : '',
      exit_code,
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
async function send_file(inv: Invocation): Promise<CommandResult> {
  const name = basename(inv.values.path);
  const file = await open(inv.values.path, 'r');
  try {
    const { size } = await file.stat();
    if (size > MAXIMUM_FILE_BYTES)
      fail_validation(inv, 'A file for a service can have at most 100 MB.');
    let upload_id: string | null = null;
    for (let sent = 0; ;) {
      const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(FILE_PART_BYTES) });
      sent += bytesRead;
      const received = (await send(inv, 'POST', '/api/connections/files', {
        json_body: {
          upload_id,
          name,
          base64: buffer.toString('base64', 0, bytesRead),
          last: sent >= size || bytesRead === 0,
        },
      })) as FilePartReceived;
      if ('file' in received) return emit(received.file, inv);
      ({ upload_id } = received);
    }
  } finally {
    await file.close();
  }
}
export async function run_service_command(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const account_path = `/api/connections/accounts/${encodeURIComponent(String(v.account))}`;
  switch (inv.command.path[1]) {
    case 'list': {
      const listed = (await send(inv, 'GET', '/api/connections')) as {
        accounts: ConnectionAccount[];
      };
      return emit_text(
        listed,
        v.as_json,
        listed.accounts.map(account_line).join('\n') || 'No service is connected.',
      );
    }
    case 'tools': {
      const listed = (await send(inv, 'GET', account_path + '/tools', {
        params: { tool: v.tool },
      })) as {
        account: ConnectionAccount;
        tools: ConnectionTool[];
      };
      const words = String(v.search ?? '')
        .toLowerCase()
        .split(/\s+/);
      if (v.tool) return emit(listed.tools[0], inv);
      const tools = listed.tools.filter((tool) =>
        words.every((word) => `${tool.tool} ${tool.description}`.toLowerCase().includes(word)),
      );
      return emit_text(
        { account: listed.account, tools },
        v.as_json,
        tools
          .map((tool) =>
            [tool.tool, EFFECT_WORDS[tool.effect], tool.choice, tool.description].join('\t'),
          )
          .join('\n') || 'No tool matches.',
      );
    }
    case 'as':
      return await run_as(inv);
    case 'run':
      return await run(inv, v.tool);
    case 'direct':
      return await run(inv, null);
    case 'file':
      return await send_file(inv);
    case 'request': {
      const asked = (await send(inv, 'POST', '/api/connections/sign-in-requests', {
        json_body: { service: v.service, reason: v.reason },
      })) as SignInAsked;
      return emit_text(
        asked,
        v.as_json,
        asked.state === 'connected'
          ? `It is connected already. Use account ${asked.account_id}.`
          : 'The User has the request in the chat. You get a message after the sign-in.',
      );
    }
    case 'result':
      return emit(
        await send(inv, 'GET', `/api/connections/cards/${encodeURIComponent(v.card_id)}/result`),
        inv,
      );
    default: {
      const choices = Object.fromEntries(
        (['allow', 'ask', 'off'] as const).flatMap((choice) =>
          (v[choice] as string[]).map((tool) => [tool, choice]),
        ),
      );
      if (!v.permission && Object.keys(choices).length === 0)
        fail_validation(inv, 'give --set, --allow, --ask or --off');
      const account = (await send(inv, 'PATCH', account_path + '/permissions', {
        json_body: { permission: v.permission, choices },
      })) as ConnectionAccount;
      return emit_text(account, v.as_json, account_line(account));
    }
  }
}
