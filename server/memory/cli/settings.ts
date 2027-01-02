import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, json, send } from '../../cli/http.ts';
import { read_text_file } from '../../cli/input.ts';
import { MEMORY_SEARCH_KEY_PATH } from '../../executor/service_calls.ts';
import { account_id_for, home_machine_id } from '../../agent_accounts/cli/names.ts';
import type { MemoryAgentOption, MemoryPage, ModelChoice } from '../contracts.ts';
import { import_old_chats, save_voice_note } from './saving.ts';

/** `claude` is the newest model of its family, `claude/NAME` one exact model and `claude@Work` one account. */
async function model_of(inv: Invocation, text: string) {
  const [agent, ...model] = text.split('/');
  const [backend_key, ...name] = agent!.split('@');
  const account_id = await account_id_for(
    inv,
    backend_key!,
    name.length ? name.join('@') : null,
    name.length ? await home_machine_id(inv) : null,
  );
  return { backend_key, account_id, model_id: model.join('/') || null };
}
/** In the form that the options take. */
function model_text(choice: ModelChoice, agents: readonly MemoryAgentOption[]): string {
  const { backend_key, account_id, model_id } = choice;
  const accounts = agents.find((agent) => agent.backend_key === backend_key)?.accounts ?? [];
  const named = accounts.find((account) => account.account_id === account_id);
  const usual = accounts.length > 1 && accounts.find(({ is_default }) => is_default);
  const notes = [
    ...(model_id === null ? ['the newest model'] : []),
    ...(!account_id && usual ? [`the default account, now ${usual.name}`] : []),
  ];
  const text = `${backend_key}${account_id && (accounts.length > 1 || !named) ? `@${named?.name ?? account_id}` : ''}${model_id ? `/${model_id}` : ''}`;
  return notes.length ? `${text} (${notes.join(', ')})` : text;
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
async function wanted_choices(inv: Invocation): Promise<Record<string, unknown>> {
  const { days_between_nights, remove_search_key } = inv.values;
  const models: [string, unknown][] = [];
  for (const name of ['notes_model', 'memory_model', 'deep_model', 'subagent_model'])
    if (inv.values[name] !== null) models.push([name, await model_of(inv, inv.values[name])]);
  const plain = [
    'only_my_taste',
    'saves_during_chat',
    'brings_at_start',
    'brings_with_messages',
    'suggests_claims',
    'publish_skills',
    'publish_advisor',
    'time_zone',
  ].map((name) => [name, inv.values[name]] as const);
  return {
    ...Object.fromEntries(plain.filter(([, value]) => value !== null)),
    ...Object.fromEntries(models),
    ...(days_between_nights === null ? {} : { days_between_nights: Number(days_between_nights) }),
    ...(remove_search_key ? { search_key: null } : {}),
  };
}
function page_text({ choices, activity, problem, search_service, agents }: MemoryPage): string {
  return [
    `The memory: ${activity}`,
    ...(problem ? [`${problem.title} ${problem.text || problem.setup_text}`.trim()] : []),
    ...Object.entries(choices ?? {}).map(([name, value]) =>
      name.endsWith('_model') && value
        ? `${name}: ${model_text(value as ModelChoice, agents)}`
        : `${name}: ${json(value)}`,
    ),
    `search_service: ${search_service ?? 'none'}`,
    'Models:',
    ...agents.flatMap(({ backend_key, accounts = [], ...agent }) =>
      (accounts.length > 1 ? accounts : [agent]).map((account) => {
        const name = 'name' in account ? `@${account.name}` : '';
        return `  ${backend_key}${name}: ${account.models.map(({ model_id }) => model_id).join(', ')}`;
      }),
    ),
  ].join('\n');
}

/** The settings of the memory. The server takes them from the User and The Boss. */
export async function run_memory_setting(inv: Invocation): Promise<CommandResult | null> {
  const { values } = inv;
  const as_json = values.as_json as boolean;
  const call = (method: string, path: string, json_body?: unknown) =>
    send(inv, method, `/api/memory${path}`, json_body === undefined ? {} : { json_body });
  const show = (result: unknown) => emit(result, as_json, JSON.stringify(result, null, 2));
  switch (inv.command.path[1]) {
    case 'on':
    case 'off': {
      const enabled = inv.command.path[1] === 'on';
      const page: MemoryPage = await call('PUT', '', { enabled });
      return emit(
        page,
        as_json,
        enabled
          ? 'The memory turns on. Run `staff memory choices` to see when it is on, or why it is not.'
          : 'The memory is off. What it has stays.',
      );
    }
    case 'choices': {
      const with_key = await save_search_key(inv);
      const change = await wanted_choices(inv);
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
    case 'lessons-not-used':
      return show(await call('GET', '/learning/not-used'));
    default:
      return null;
  }
}
