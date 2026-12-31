import { parts } from '../transfers.ts';
import { read_set } from './past.ts';
import { run_memory_setting } from './settings.ts';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, send } from '../../cli/http.ts';
import { read_json_input } from '../../cli/input.ts';
import type { MemoryCommandAnswer, MemoryCommandDescription } from '../contracts.ts';

export async function run_memory_command(inv: Invocation): Promise<CommandResult> {
  const setting = await run_memory_setting(inv);
  if (setting !== null) return setting;
  if (inv.command.path[1] === 'report') {
    const result = await send(
      inv,
      'GET',
      '/api/memory/past-work/' + encodeURIComponent(String(inv.values.load)),
    );
    return emit(result, inv.values.as_json as boolean, JSON.stringify(result, null, 2));
  }
  if (['preview', 'confirm'].includes(inv.command.path[1]!)) {
    const { folder, digest, report } = inv.values;
    let result;
    for (const piece of parts(read_set(String(folder)))) {
      result = await send(inv, 'POST', '/api/memory/past-work', {
        json_body: {
          ...piece,
          ...(piece.last && inv.command.path[1] === 'confirm' ? { digest, report } : {}),
        },
        transport_limits: { connect_ms: 30000, write_ms: 30000, read_ms: 420000 },
      });
    }
    return emit(result, inv.values.as_json as boolean, JSON.stringify(result, null, 2));
  }
  const name = inv.values.name as string | null;
  if (inv.command.path[1] === 'use') {
    const answer = (await send(inv, 'POST', `/api/memory/commands/${encodeURIComponent(name!)}`, {
      json_body: await read_json_input(inv, 'fields of the command'),
    })) as MemoryCommandAnswer;
    const result = emit(
      answer,
      inv.values.as_json as boolean,
      [answer.text, ...answer.notices].join('\n\n'),
    );
    return answer.is_error ? { ...result, exit_code: 1 } : result;
  }
  const { commands } = (await send(inv, 'GET', '/api/memory/commands')) as {
    commands: readonly MemoryCommandDescription[];
  };
  const shown = name ? commands.filter((command) => command.name === name) : commands;
  return emit(
    { commands: shown },
    inv.values.as_json as boolean,
    shown
      .map((command) =>
        name
          ? `${command.name}: ${command.description}\n\n${JSON.stringify(command.input_schema, null, 2)}`
          : `${command.name}: ${command.description.split('\n', 1)[0]}`,
      )
      .join('\n') || `The memory has no command ${name}.`,
  );
}
