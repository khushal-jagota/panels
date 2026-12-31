import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, json, send } from '../../cli/http.ts';
import { read_json_input, read_text_file } from '../../cli/input.ts';
import { MEMORY_SEARCH_KEY_PATH } from '../../executor/service_calls.ts';
import type { MemoryPage } from '../contracts.ts';
import { import_old_chats, save_voice_note } from './saving.ts';

/** `claude` is the newest model of its family. `claude/NAME` is one exact model. */
function model_of(text: string) {
  const [backend_key, ...model] = text.split('/');
  return { backend_key, model_id: model.join('/') || null };
}
async function save_search_key(inv: Invocation): Promise<MemoryPage | null> {
  const { search_service, search_key_file, remove_search_key } = inv.values;
  if ((search_service === null) !== (search_key_file === null))
    fail_validation(inv, 'pass --search-service and --search-key-file together');
  if (remove_search_key && search_service !== null)
    fail_validation(inv, 'pass a search key or --remove-search-key, not both');
  if (search_service === null) return null;
  const key = (await read_text_file(inv, search_key_file)).trim();
  return send(inv, 'POST', MEMORY_SEARCH_KEY_PATH, { json_body: { service: search_service, key } });
}
function wanted_choices(inv: Invocation): Record<string, unknown> {
  const { notes_model, memory_model, days_between_nights, remove_search_key } = inv.values;
  const plain = [
    'only_my_taste',
    'saves_during_chat',
    'brings_at_start',
    'brings_with_messages',
    'suggests_claims',
    'time_zone',
  ].map((name) => [name, inv.values[name]] as const);
  return {
    ...Object.fromEntries(plain.filter(([, value]) => value !== null)),
    ...(notes_model === null ? {} : { notes_model: model_of(notes_model) }),
    ...(memory_model === null ? {} : { memory_model: model_of(memory_model) }),
    ...(days_between_nights === null ? {} : { days_between_nights: Number(days_between_nights) }),
    ...(remove_search_key ? { search_key: null } : {}),
  };
}
function page_text({ choices, activity, problem, search_service, agents }: MemoryPage): string {
  return [
    `The memory: ${activity}`,
    ...(problem ? [`${problem.title} ${problem.text || problem.setup_text}`.trim()] : []),
    ...Object.entries(choices ?? {}).map(([name, value]) => `${name}: ${json(value)}`),
    `search_service: ${search_service ?? 'none'}`,
    'Models:',
    ...agents.map(
      ({ backend_key, models }) =>
        `  ${backend_key}: ${models.map(({ model_id }) => model_id).join(', ')}`,
    ),
  ].join('\n');
}

/** What the User does in Settings and Review. The server takes it from the User and The Boss. */
export async function run_memory_setting(inv: Invocation): Promise<CommandResult | null> {
  const { values } = inv;
  const as_json = values.as_json as boolean;
  const call = (method: string, path: string, json_body?: unknown) =>
    send(inv, method, `/api/memory${path}`, json_body === undefined ? {} : { json_body });
  const show = (result: unknown) => emit(result, as_json, JSON.stringify(result, null, 2));
  const part = (name: string) => encodeURIComponent(String(values[name]));
  switch (inv.command.path[1]) {
    case 'on':
    case 'off': {
      const enabled = inv.command.path[1] === 'on';
      const page: MemoryPage = await call('PUT', '', { enabled });
      return emit(
        page,
        as_json,
        enabled
          ? 'The memory turns on. Run `panels memory choices` to see when it is on, or why it is not.'
          : 'The memory is off. What it has stays.',
      );
    }
    case 'choices': {
      const with_key = await save_search_key(inv);
      const change = wanted_choices(inv);
      const page: MemoryPage = Object.keys(change).length
        ? await call('PUT', '', change)
        : (with_key ?? (await call('GET', '')));
      return emit(page, as_json, page_text(page));
    }
    case 'voice':
      return save_voice_note(inv);
    case 'chats':
      return import_old_chats(inv);
    case 'try-again':
      return show(await call('POST', values.only_lessons ? '/learning/try-again' : '/try-again'));
    case 'allow-removal':
      return show(await call('POST', '/allow-removal'));
    case 'lessons-not-used':
      return show(await call('GET', '/learning/not-used'));
    case 'load':
      return show(await call('POST', `/past-work/${part('load')}/${values.action}`));
    case 'claims': {
      const { accept, reject } = values;
      if (accept.length && reject.length)
        fail_validation(inv, 'pass --accept or --reject, not both');
      const claims = [...accept, ...reject].map(Number);
      return show(
        claims.length
          ? await call('POST', '/claims/judge', { claims, accepted: accept.length > 0 })
          : await call('GET', '/claims'),
      );
    }
    case 'sources':
      return show(
        values.input_json === null
          ? await call('GET', '/sources')
          : await call('PATCH', '/sources', await read_json_input(inv, 'change of the sources')),
      );
    case 'source': {
      const { action } = values;
      const path = `/sources/${part('source')}`;
      if (action === 'channels' || action === 'calendars')
        return show(await call('GET', `${path}/${action}`));
      return show(
        action === 'status'
          ? await call('GET', `${path}/archive`)
          : await call('POST', `${path}/archive`, { action }),
      );
    }
    case 'mac-source': {
      const { machine_id, off, allow } = values;
      if ([machine_id !== null, off, allow].filter(Boolean).length !== 1)
        fail_validation(inv, 'pass one of --machine, --off and --allow');
      const path = `/mac-sources/${values.source}`;
      return show(
        allow ? await call('POST', `${path}/allow`) : await call('PUT', path, { machine_id }),
      );
    }
    case 'working-text':
      return show(
        values.input_json === null
          ? await call('GET', '/working-text')
          : await call('PUT', '/working-text', await read_json_input(inv, 'change of the text')),
      );
    case 'guidance': {
      const { action } = values;
      const path = `/api/worker-types/${part('worker_type')}/learning`;
      if (action === null) return show(await send(inv, 'GET', path));
      return show(
        await send(inv, action === 'lock' ? 'PUT' : 'POST', `${path}/${action}`, {
          json_body: await read_json_input(inv, 'change of the guidance'),
        }),
      );
    }
    default:
      return null;
  }
}
