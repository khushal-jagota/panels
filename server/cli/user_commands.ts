/** The things that the User does with a button and that had no command. Each one is one request. */
import { randomUUID } from 'node:crypto';
import { AVATAR_CHARACTERS, AVATAR_COLOURS, AVATAR_EYES } from '../managers/logic/avatar.ts';
import type { CommandResult, Invocation } from './contracts.ts';
import type { TextInput } from './input.ts';
import {
  argument,
  boolean,
  choice,
  integer,
  option,
  readable_file,
  text,
  type CliArgument,
  type CliOption,
} from './declarations.ts';

type Values = Record<string, any>;
interface Request {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly params?: Values;
  readonly body?: unknown;
}
export interface UserCommand {
  readonly path: string;
  readonly description: string;
  readonly inputs: readonly (CliArgument | CliOption)[];
  readonly request: (inv: Invocation, v: Values) => Request | Promise<Request>;
  /** The part of the answer to print. Default: all of it. */
  readonly shown?: (answer: Values) => Values;
}

// The command tree imports this file, so the code that runs a command loads only for a run.
const http = () => import('./http.ts');
const read_json_input = async (inv: Invocation, label: string) =>
  (await import('./input.ts')).read_json_input(inv, label);
const read_text = async (inv: Invocation, input: TextInput) =>
  (await import('./input.ts')).read_text(inv, input);

const q = (value: unknown) => encodeURIComponent(String(value));
const given = (values: Values): Values =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value != null));
const get = (path: string, params?: Values): Request => ({ method: 'GET', path, params });
const post = (path: string, body: unknown = {}, params?: Values): Request => ({
  method: 'POST',
  path,
  body,
  params,
});
const remove = (path: string, params?: Values, body?: unknown): Request => ({
  method: 'DELETE',
  path,
  params,
  body,
});

const id = (key: string, name: string, description?: string) =>
  argument(key, `<${name}>`, text, { description });
const need = (key: string, flag: string, description: string) =>
  option(key, flag, text, { required: true, description });
const may = (key: string, flag: string, description: string) =>
  option(key, flag, text, { description });
const json_body = () =>
  option('input_json', '--input-json <FILE>', readable_file, {
    description: 'Read the JSON object from this file, or - for stdin. Default: stdin.',
  });
/** A key on the command line stays in the history of the shell, so it has no option for its words. */
const secret_file = () =>
  option('body_file', '--body-file <FILE>', readable_file, {
    description: 'Read it from this file, or - for stdin. Default: stdin.',
  });
const secret = async (inv: Invocation, label: string): Promise<string> =>
  (await read_text(inv, { inline: 'value', label, exact: true }))!.replace(/\r?\n$/, '');
const words = (label: string) => (inv: Invocation) => read_text(inv, { inline: 'message', label });
const message = () => [
  option('message', '--message <TEXT>', text, { description: 'Use this text.' }),
  option('body_file', '--body-file <FILE>', readable_file, {
    description: 'Read the text from this file, or - for stdin. Default: stdin.',
  }),
];
const switched = () => argument('state', '<ON_OR_OFF>', choice(['on', 'off']));

// Accounts of the agent programs
const PROGRAM = () =>
  id('program', 'PROGRAM', 'The agent program, as agent-program list shows it.');
const NAMED = () => id('account', 'ACCOUNT', 'The name of the account in staff account list.');
async function account(inv: Invocation, program: string, name: string | null): Promise<string> {
  const { account_id_for } = await import('../agent_accounts/cli/names.ts');
  return account_id_for(inv, program, name, null);
}
const account_path = async (inv: Invocation, v: Values) =>
  `/api/agent-accounts/${q(await account(inv, v.program, v.account))}`;

// Programs on a machine
const MACHINE = () => may('machine_id', '--machine <MACHINE_ID>', 'Default: the home machine.');
const ACCOUNT = () =>
  may('account', '--account <NAME>', 'Name the account when the program has several.');
const backend = (v: Values) => `/api/conversation/backends/${q(v.program)}`;
const on_machine = (v: Values) => given({ machine_id: v.machine_id });
const sign_in_place = async (inv: Invocation, v: Values) =>
  given({
    machine_id: v.machine_id,
    account_id: await account(inv, v.program, v.account),
  });
const SESSION = () => id('session_id', 'SIGN_IN_ID', 'The ID that agent-program sign-in printed.');

// Connected services
const SERVICE_ACCOUNT = () => id('account', 'ACCOUNT_ID');
const connected = (v: Values) => `/api/connections/accounts/${q(v.account)}`;
const service_target = (v: Values) =>
  given({ service: v.service, mcp_address: v.mcp_address, account_id: v.account_id });
const service_inputs = () => [
  argument('service', '[SERVICE]', text, { description: 'The service, for example gmail.' }),
  may('mcp_address', '--mcp-address <URL>', 'The address of an MCP server, instead of a service.'),
  may('account_id', '--account <ACCOUNT_ID>', 'Sign in again with this account.'),
];
const CARD = () => id('card_id', 'CARD_ID');

// Saved keys
const KEY = () => id('credential_id', 'CREDENTIAL_ID');
const KEY_REQUEST = () => id('request_id', 'REQUEST_ID');
const key_request = (v: Values) => `/api/credentials/requests/${q(v.request_id)}`;
const REVISION = () =>
  option('expected_revision', '--expected-revision <INTEGER>', integer(1), { required: true });

const THE_MACHINE = () => id('machine_id', 'MACHINE_ID');
const machine = (v: Values) => `/api/machines/${q(v.machine_id)}`;
const cloud = (v: Values) => `/api/cloud-computers/${q(v.machine_id)}`;
const CONVERSATION = () => id('conversation_id', 'CONVERSATION_ID');
const conversation = (v: Values) => `/api/conversation/conversations/${q(v.conversation_id)}`;
const HELD = () => id('waiting_id', 'MESSAGE_ID', 'The ID from conversation waiting.');
const SKILL = () => id('name', 'NAME');
const SKILL_REVISION = () =>
  need('revision', '--revision <TEXT>', 'The revision from personal-skill list.');
const FOUND = () => [
  need('machine_id', '--machine <MACHINE_ID>', 'The computer that has it.'),
  need('found_id', '--id <ID>', 'Its ID in the list.'),
  need('revision', '--revision <TEXT>', 'Its revision in the list.'),
];
const TYPE = () => id('worker_type', 'WORKER_TYPE');
const refresh = (description: string) =>
  option('refresh', '--refresh', boolean, { default: false, description });
const home_zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const ZONE = () => may('zone', '--zone <ZONE>', 'Default: the time zone of this machine.');
const LOOK = () => [
  option('character', '--character <NAME>', choice([...AVATAR_CHARACTERS]), {
    description: 'The figure of the picture. Give --eyes too.',
  }),
  option('eyes', '--eyes <NAME>', choice([...AVATAR_EYES]), {
    description: 'The eyes of the picture. Give --character too.',
  }),
  option('colour', '--color <COLOR>', choice([...AVATAR_COLOURS]), { description: 'The color.' }),
];
const look = (v: Values) => ({
  ...given({ colour: v.colour }),
  ...(v.character == null && v.eyes == null
    ? {}
    : { avatar: { character: v.character, eyes: v.eyes } }),
});
const CHOICE = () => [
  need('backend', '--backend <BACKEND>', 'The agent program.'),
  need('model', '--model <MODEL>', 'The model.'),
  may('reasoning_effort', '--reasoning-effort <TEXT>', 'The reasoning effort.'),
];
const model_choice = (v: Values) => ({
  employee_backend: v.backend,
  employee_launch_model: v.model,
  employee_launch_reasoning_effort: v.reasoning_effort ?? null,
});
const chosen_with_account = async (inv: Invocation, v: Values) => ({
  ...model_choice(v),
  employee_account_id: await account(inv, v.backend, v.account),
});
/** A chat takes another account with the next message, as in the app. */
const use_account = (kind: 'tickets' | 'managers') => async (inv: Invocation, v: Values) =>
  post(`/api/${kind}/${q(v.agent_id)}/conversation/send`, {
    content: [{ piece: 'text', text: await words('message')(inv) }],
    sender_label: 'The Boss',
    backend_key: v.program,
    account_id: await account(inv, v.program, v.account),
    sender_message_id: randomUUID(),
  });
const USE_ACCOUNT = () => [
  need('program', '--program <PROGRAM>', 'The agent program of the chat.'),
  need('account', '--account <NAME>', 'The name of the account in staff account list.'),
  ...message(),
];

export const USER_GROUPS: readonly (readonly [path: string, description: string])[] = [
  ['agent-program', 'Install, update and sign in the agent programs on a machine.'],
  ['cloud-computer', 'Turn cloud computers on or off, and decide what happens to one.'],
  ['device', 'List and remove the phones and browsers of the User.'],
  ['notification', 'Read and set which notifications the User gets.'],
  ['personal-skill', 'Bring skills from computers, files and links, and keep them.'],
  ['usage', 'Read the limits and the recorded use of the agent accounts.'],
  ['wrapped', 'Read and make the page about a month.'],
];

export const USER_COMMANDS: readonly UserCommand[] = [
  {
    path: 'chief changes',
    description: 'List what The Boss changed with the rights of the User, newest first.',
    inputs: [option('limit', '--limit <INTEGER>', integer(1, 500), { default: 50 })],
    request: (_inv, v) => get('/api/chief-changes', { limit: v.limit }),
  },
  // Accounts
  {
    path: 'account add',
    description: 'Add an account to an agent program. Then sign it in with agent-program sign-in.',
    inputs: [
      PROGRAM(),
      id('name', 'NAME'),
      may(
        'present_name',
        '--present-name <NAME>',
        'Name the existing account when adding the second one.',
      ),
    ],
    request: (_inv, v) =>
      post(
        '/api/agent-accounts',
        given({ program: v.program, name: v.name, present_name: v.present_name }),
      ),
  },
  {
    path: 'account rename',
    description: 'Give an account of an agent program another name.',
    inputs: [PROGRAM(), NAMED(), id('name', 'NEW_NAME')],
    request: async (inv, v) => ({
      method: 'PATCH',
      path: await account_path(inv, v),
      body: { name: v.name },
    }),
  },
  {
    path: 'account default',
    description: 'Make an account the default of its agent program.',
    inputs: [PROGRAM(), NAMED()],
    request: async (inv, v) => ({
      method: 'PATCH',
      path: await account_path(inv, v),
      body: { is_default: true },
    }),
  },
  {
    path: 'account remove',
    description: 'Remove an account of an agent program and sign it out on each machine.',
    inputs: [
      PROGRAM(),
      NAMED(),
      may('new_default', '--new-default <NAME>', 'The next default, if this one is the default.'),
    ],
    request: async (inv, v) =>
      post((await account_path(inv, v)) + '/remove', {
        new_default: v.new_default == null ? null : await account(inv, v.program, v.new_default),
      }),
  },
  {
    path: 'account close-notice',
    description: 'Close the notice about a removed account.',
    inputs: [id('notice_id', 'NOTICE_ID')],
    request: (_inv, v) => post(`/api/agent-accounts/removal-notices/${q(v.notice_id)}/close`),
  },
  // Agent programs
  {
    path: 'agent-program list',
    description: 'List the agent programs of a machine with their versions, models and sign-ins.',
    inputs: [MACHINE()],
    request: (_inv, v) => get('/api/conversation/backends', on_machine(v)),
  },
  {
    path: 'agent-program refresh',
    description: 'Look again for the versions, models and figures of the agent programs.',
    inputs: [MACHINE()],
    request: (_inv, v) => post('/api/conversation/backends/refresh', {}, on_machine(v)),
  },
  {
    path: 'agent-program install',
    description: 'Install an agent program on a machine.',
    inputs: [PROGRAM(), MACHINE()],
    request: (_inv, v) =>
      post(backend(v) + '/install', { install_id: randomUUID() }, on_machine(v)),
  },
  {
    path: 'agent-program update',
    description: 'Update an agent program on a machine.',
    inputs: [PROGRAM(), MACHINE()],
    request: (_inv, v) => post(backend(v) + '/update', {}, on_machine(v)),
  },
  {
    path: 'agent-program follow-update',
    description: 'Read how far an install or an update is.',
    inputs: [PROGRAM(), id('update_id', 'UPDATE_ID'), MACHINE()],
    request: (_inv, v) => get(`${backend(v)}/update/${q(v.update_id)}`, on_machine(v)),
  },
  {
    path: 'agent-program cancel-update',
    description: 'Cancel an update that waits.',
    inputs: [PROGRAM(), id('update_id', 'UPDATE_ID'), MACHINE()],
    request: (_inv, v) => remove(`${backend(v)}/update/${q(v.update_id)}`, on_machine(v)),
  },
  {
    path: 'agent-program sign-in',
    description:
      'Start a sign-in on a machine. Send the User the link and the code that it prints.',
    inputs: [PROGRAM(), MACHINE(), ACCOUNT()],
    request: async (inv, v) => post(backend(v) + '/sign-in', {}, await sign_in_place(inv, v)),
  },
  {
    path: 'agent-program sign-in-status',
    description: 'Read if a sign-in on a machine is done.',
    inputs: [PROGRAM(), MACHINE(), ACCOUNT()],
    request: async (inv, v) => get(backend(v) + '/sign-in', await sign_in_place(inv, v)),
  },
  {
    path: 'agent-program finish-sign-in',
    description: 'Give a sign-in the address where the browser of the User ended.',
    inputs: [PROGRAM(), SESSION(), MACHINE(), ACCOUNT(), secret_file()],
    request: async (inv, v) =>
      post(
        `${backend(v)}/sign-in/${q(v.session_id)}/return-url`,
        { return_url: await secret(inv, 'address') },
        await sign_in_place(inv, v),
      ),
  },
  {
    path: 'agent-program cancel-sign-in',
    description: 'Stop a sign-in that waits for the User.',
    inputs: [PROGRAM(), SESSION(), MACHINE(), ACCOUNT()],
    request: async (inv, v) =>
      remove(`${backend(v)}/sign-in/${q(v.session_id)}`, await sign_in_place(inv, v)),
  },
  {
    path: 'agent-program sign-out',
    description: 'Sign an agent program out on a machine.',
    inputs: [PROGRAM(), MACHINE(), ACCOUNT()],
    request: async (inv, v) => remove(backend(v) + '/sign-in', await sign_in_place(inv, v)),
  },
  ...(['show', 'hide'] as const).map((action): UserCommand => ({
    path: `agent-program ${action}-model`,
    description:
      action === 'show'
        ? 'Offer a model again in the lists of models.'
        : 'Take a model out of the lists of models.',
    inputs: [PROGRAM(), id('model', 'MODEL'), MACHINE()],
    request: (_inv, v) => ({
      method: 'PUT',
      path: `${backend(v)}/models/${q(v.model)}/enablement`,
      params: on_machine(v),
      body: { enabled: action === 'show' },
    }),
  })),
  // Usage
  {
    path: 'usage limits',
    description: 'Show how much of its limits each agent account used.',
    inputs: [refresh('Ask the machines again. Read once more for the new figures.')],
    request: (_inv, v) =>
      v.refresh ? post('/api/conversation/usage/refresh') : get('/api/conversation/usage/accounts'),
  },
  {
    path: 'usage recorded',
    description: 'Show the recorded use of each model. Read again while a machine is checking.',
    inputs: [
      need('since', '--since <YYYY-MM-DD>', 'The first day.'),
      need('until', '--until <YYYY-MM-DD>', 'The last day.'),
      ZONE(),
      refresh('Ask every machine again.'),
    ],
    request: (_inv, v) =>
      post(
        `/api/conversation/usage/recorded/${v.refresh ? 'refresh' : 'open'}`,
        {},
        { sinceDay: v.since, untilDay: v.until, timeZone: v.zone ?? home_zone() },
      ),
  },
  // Services
  {
    path: 'service setup',
    description: 'Show the ways to connect a service and the fields that each way needs.',
    inputs: [id('service', 'SERVICE')],
    request: (_inv, v) => get(`/api/connections/services/${q(v.service)}/setup`),
  },
  {
    path: 'service connect',
    description: 'Start a sign-in to a service. Send the User the link that it prints.',
    inputs: [
      ...service_inputs(),
      may('setup_of', '--setup-of <ACCOUNT_ID>', 'Use the saved setup of this account.'),
      option('client_file', '--client <FILE>', readable_file, {
        description: 'The setup fields of the service as a JSON object, or - for stdin.',
      }),
    ],
    request: async (inv, v) =>
      post('/api/connections/sign-ins', {
        ...service_target(v),
        ...given({ setup_of: v.setup_of }),
        ...(v.client_file == null
          ? {}
          : {
              client: await read_json_input(
                { ...inv, values: { ...v, input_json: v.client_file } },
                'setup',
              ),
            }),
      }),
  },
  {
    path: 'service connect-status',
    description: 'Read if a sign-in to a service is done.',
    inputs: [id('attempt_id', 'SIGN_IN_ID', 'The ID that service connect printed.')],
    request: (_inv, v) => get(`/api/connections/sign-ins/${q(v.attempt_id)}`),
  },
  {
    path: 'service connect-key',
    description: 'Connect a service with a key. Give the fields of service setup as JSON on stdin.',
    inputs: [
      ...service_inputs(),
      option('auth_type', '--auth-type <TYPE>', choice(['api_key', 'custom_credential']), {
        default: 'api_key',
      }),
      may('header_name', '--header-name <TEXT>', 'The header that an MCP server reads.'),
      json_body(),
    ],
    request: async (inv, v) =>
      post('/api/connections/keys', {
        ...service_target(v),
        ...given({ header_name: v.header_name }),
        auth_type: v.auth_type,
        fields: await read_json_input(inv, 'fields'),
      }),
  },
  {
    path: 'service check',
    description: 'Check a connected account again.',
    inputs: [SERVICE_ACCOUNT()],
    request: (_inv, v) => post(connected(v) + '/check'),
  },
  {
    path: 'service disconnect',
    description: 'Disconnect an account and delete its sign-in here.',
    inputs: [SERVICE_ACCOUNT()],
    request: (_inv, v) => remove(connected(v)),
  },
  {
    path: 'service take-back',
    description: 'Take back an approval that the User gave a script or an action.',
    inputs: [SERVICE_ACCOUNT(), id('approval_id', 'APPROVAL_ID')],
    request: (_inv, v) => remove(`${connected(v)}/scripts/${q(v.approval_id)}`),
  },
  {
    path: 'service retry-delivery',
    description: 'Send the result of a card to its agent again.',
    inputs: [CARD()],
    request: (_inv, v) => post(`/api/connections/cards/${q(v.card_id)}/retry-delivery`),
  },
  {
    path: 'service macs',
    description: 'List the Macs that can serve iMessage.',
    inputs: [may('account_id', '--account <ACCOUNT_ID>', 'The connected iMessage account.')],
    request: (_inv, v) =>
      get('/api/connections/imessage/macs', given({ account_id: v.account_id })),
  },
  {
    path: 'service imessage-setup',
    description:
      'Do one step of the iMessage setup. The person allows it on the Mac. The connection can send only if service connect-key gets the field "sending" with the value "true".',
    inputs: [
      THE_MACHINE(),
      argument(
        'step',
        '<STEP>',
        choice(['status', 'disk', 'contacts', 'automation', 'full_disk_access']),
      ),
    ],
    request: (_inv, v) =>
      post('/api/connections/imessage/setup', { machine_id: v.machine_id, action: v.step }),
  },
  {
    path: 'service old-copies',
    description: 'Keep the old copies of a service in the agent programs on or off.',
    inputs: [id('service', 'SERVICE'), switched()],
    request: (_inv, v) => ({
      method: 'PUT',
      path: `/api/connections/old-copies/${q(v.service)}`,
      body: { on: v.state === 'on' },
    }),
  },
  {
    path: 'service found',
    description: 'List the connections that the agent programs on the computers have.',
    inputs: [may('machine_id', '--machine <MACHINE_ID>', 'Look only on this computer.')],
    request: (_inv, v) => get('/api/connections/found', on_machine(v)),
  },
  {
    path: 'service copy-found',
    description: 'Copy a found connection with its key to the home.',
    inputs: FOUND(),
    request: (_inv, v) =>
      post('/api/connections/found/copy', {
        machine_id: v.machine_id,
        id: v.found_id,
        revision: v.revision,
      }),
  },
  // Saved keys
  {
    path: 'credential add',
    description: 'Save a key under a name. Give its secret as JSON on stdin.',
    inputs: [
      id('name', 'NAME'),
      option('auth_kind', '--auth-kind <CHOICE>', choice(['bearer', 'header', 'basic', 'fields']), {
        required: true,
        description:
          'bearer {token}, header {header_name, value}, basic {username, password} or fields {fields}.',
      }),
      json_body(),
    ],
    request: async (inv, v) =>
      post('/api/credentials', {
        scheme: 'local',
        name: v.name,
        auth_kind: v.auth_kind,
        secret: await read_json_input(inv, 'secret'),
      }),
  },
  {
    path: 'credential set-value',
    description: 'Replace one value of a saved key. Give the value on stdin.',
    inputs: [KEY(), id('value_name', 'VALUE_NAME'), REVISION(), secret_file()],
    request: async (inv, v) => ({
      method: 'PUT',
      path: `/api/credentials/${q(v.credential_id)}/values/${q(v.value_name)}`,
      body: { expected_revision: v.expected_revision, value: await secret(inv, 'value') },
    }),
  },
  {
    path: 'credential delete',
    description: 'Delete a saved key.',
    inputs: [KEY()],
    request: (_inv, v) => remove(`/api/credentials/${q(v.credential_id)}`),
  },
  {
    path: 'credential save-request',
    description: 'Save the key that an agent asked for. Give {name, value, expected_revision}.',
    inputs: [KEY_REQUEST(), json_body()],
    request: async (inv, v) => post(key_request(v) + '/save', await read_json_input(inv, 'key')),
  },
  {
    path: 'credential reject-request',
    description: 'Tell an agent that it does not get the key.',
    inputs: [KEY_REQUEST()],
    request: (_inv, v) => post(key_request(v) + '/reject'),
  },
  {
    path: 'credential retry-request',
    description: 'Tell an agent again that its key is here.',
    inputs: [KEY_REQUEST()],
    request: (_inv, v) => post(key_request(v) + '/retry-delivery'),
  },
  // Machines
  {
    path: 'machine rename',
    description: 'Give a machine another name.',
    inputs: [THE_MACHINE(), id('name', 'NAME')],
    request: (_inv, v) => ({ method: 'PATCH', path: machine(v), body: { name: v.name } }),
  },
  {
    path: 'machine install-git',
    description: 'Install Git on a machine.',
    inputs: [THE_MACHINE()],
    request: (_inv, v) => post('/api/github/git/install', {}, { machine_id: v.machine_id }),
  },
  {
    path: 'machine removal',
    description: 'Show what a removal of a machine stops, and how far it is.',
    inputs: [THE_MACHINE()],
    request: (_inv, v) => get(machine(v) + '/removal'),
  },
  {
    path: 'machine remove',
    description: 'Remove a machine after its work moved. It first looks for work that only it has.',
    inputs: [THE_MACHINE()],
    request: (_inv, v) => post(machine(v) + '/remove'),
  },
  {
    path: 'machine gone',
    description: 'Remove a machine that does not come back. Work that only it has is lost.',
    inputs: [
      THE_MACHINE(),
      may('destination', '--move-work-to <MACHINE_ID>', 'The machine that goes on with its work.'),
    ],
    request: (_inv, v) =>
      post(machine(v) + '/gone', { destination_machine_id: v.destination ?? null }),
  },
  {
    path: 'machine logins-ended',
    description: 'Say that the person ended the logins of a machine that is gone.',
    inputs: [THE_MACHINE()],
    request: (_inv, v) => post(machine(v) + '/logins-ended'),
  },
  {
    path: 'machine move-server',
    description: 'Move the server of Regular Staff to this machine. All work stops for the move.',
    inputs: [
      THE_MACHINE(),
      need('server_url', '--server-url <URL>', 'The HTTPS address of the server on that machine.'),
      option('port', '--port <INTEGER>', integer(1, 65535), { required: true }),
    ],
    request: (_inv, v) => post(machine(v) + '/move', { server_url: v.server_url, port: v.port }),
  },
  {
    path: 'machine server-move',
    description: 'Read how far the move of the server is.',
    inputs: [],
    request: () => get('/api/server-move'),
  },
  // Cloud computers
  {
    path: 'cloud-computer list',
    description: 'List the cloud computers, and whether new ones start.',
    inputs: [],
    request: () => get('/api/cloud-computers'),
  },
  {
    path: 'cloud-computer switch',
    description: 'Turn cloud computers on or off.',
    inputs: [switched()],
    request: (_inv, v) => ({
      method: 'PUT',
      path: '/api/cloud-computers/switch',
      body: { on: v.state === 'on' },
    }),
  },
  {
    path: 'cloud-computer try-again',
    description: 'Try again to start a cloud computer.',
    inputs: [THE_MACHINE()],
    request: (_inv, v) => post(cloud(v) + '/try-again'),
  },
  {
    path: 'cloud-computer start-new',
    description: 'Go on with the work of a cloud computer on a new one.',
    inputs: [THE_MACHINE()],
    request: (_inv, v) => post(cloud(v) + '/start-new'),
  },
  {
    path: 'cloud-computer delete-with-work',
    description: 'Delete a cloud computer with its work. Give the {kept, count} that you saw.',
    inputs: [THE_MACHINE(), json_body()],
    request: async (inv, v) =>
      post(cloud(v) + '/delete-with-work', await read_json_input(inv, 'kept work')),
  },
  // Devices and notifications
  {
    path: 'device list',
    description: 'List the phones and browsers that can open Regular Staff.',
    inputs: [],
    request: () => get('/api/devices'),
  },
  {
    path: 'device remove',
    description: 'Remove a phone or a browser. It must connect again.',
    inputs: [id('kind', 'KIND'), id('device_id', 'DEVICE_ID')],
    request: (_inv, v) => remove(`/api/devices/${q(v.kind)}/${q(v.device_id)}`),
  },
  {
    path: 'notification settings',
    description: 'Read which notifications the User gets.',
    inputs: [],
    request: () => get('/api/notifications/settings'),
  },
  {
    path: 'notification set',
    description: 'Turn one kind of notification on or off for one subject.',
    inputs: [id('subject', 'SUBJECT'), id('type', 'TYPE'), switched()],
    request: (_inv, v) => ({
      method: 'PUT',
      path: `/api/notifications/preferences/${q(v.subject)}/${q(v.type)}`,
      body: { enabled: v.state === 'on' },
    }),
  },
  // Personal skills
  {
    path: 'personal-skill list',
    description: 'List the saved personal skills and the skills on the computers.',
    inputs: [may('machine_id', '--machine <MACHINE_ID>', 'Look only on this computer.')],
    request: (_inv, v) => get('/api/personal-skills', on_machine(v)),
  },
  {
    path: 'personal-skill show',
    description: 'Read a saved personal skill.',
    inputs: [SKILL(), SKILL_REVISION()],
    request: (_inv, v) => get(`/api/personal-skills/saved/${q(v.name)}`, { revision: v.revision }),
  },
  {
    path: 'personal-skill delivery',
    description: 'Show the computers that did not get the personal skills.',
    inputs: [],
    request: () => get('/api/personal-skills/delivery'),
  },
  {
    path: 'personal-skill preview',
    description: 'Read a skill that a computer has.',
    inputs: FOUND(),
    request: (_inv, v) =>
      post('/api/personal-skills/preview', {
        machine_id: v.machine_id,
        id: v.found_id,
        revision: v.revision,
      }),
  },
  {
    path: 'personal-skill copy',
    description: 'Save a skill of a computer for all agents.',
    inputs: [
      ...FOUND(),
      may(
        'replace_revision',
        '--replace-revision <TEXT>',
        'Replace the saved skill at this revision.',
      ),
    ],
    request: (_inv, v) =>
      post('/api/personal-skills/copy', {
        machine_id: v.machine_id,
        id: v.found_id,
        revision: v.revision,
        ...given({ replace_revision: v.replace_revision }),
      }),
  },
  {
    path: 'personal-skill import',
    description: 'Open the skills behind a GitHub link and print a review of them.',
    inputs: [id('link', 'LINK')],
    request: (_inv, v) => post('/api/personal-skills/import', { link: v.link }),
  },
  {
    path: 'personal-skill discard-import',
    description: 'Drop the review of an import.',
    inputs: [id('import_id', 'IMPORT_ID')],
    request: (_inv, v) => remove(`/api/personal-skills/import/${q(v.import_id)}`),
  },
  {
    path: 'personal-skill add',
    description:
      'Save skills from JSON: {source: "write", name, description, instructions}, or {review, skills} of an import.',
    inputs: [json_body()],
    request: async (inv) =>
      post('/api/personal-skills/add', await read_json_input(inv, 'personal skill')),
  },
  {
    path: 'personal-skill edit',
    description: 'Change a saved personal skill from JSON {revision, description, body}.',
    inputs: [SKILL(), json_body()],
    request: async (inv, v) => ({
      method: 'PATCH',
      path: `/api/personal-skills/${q(v.name)}`,
      body: await read_json_input(inv, 'personal skill'),
    }),
  },
  {
    path: 'personal-skill delete',
    description: 'Delete a saved personal skill.',
    inputs: [SKILL(), SKILL_REVISION()],
    request: (_inv, v) =>
      remove(`/api/personal-skills/${q(v.name)}`, undefined, { revision: v.revision }),
  },
  // Packages, Wrapped and pages
  {
    path: 'package publish',
    description: 'Publish the package draft of a Manager. User and The Boss only.',
    inputs: [
      id('manager_id', 'MANAGER_ID'),
      option('draft_revision', '--draft-revision <INTEGER>', integer(1), {
        required: true,
        description: 'The revision of the draft that you read.',
      }),
    ],
    request: (_inv, v) =>
      post(`/api/managers/${q(v.manager_id)}/package/publish`, {
        draft_revision: v.draft_revision,
      }),
  },
  {
    path: 'wrapped list',
    description: 'List the months and whether each has its page.',
    inputs: [ZONE()],
    request: (_inv, v) => get('/api/wrapped', { zone: v.zone ?? home_zone(), shelf: true }),
  },
  {
    path: 'wrapped show',
    description: 'Read the page about a month.',
    inputs: [id('month', 'MONTH', 'In YYYY-MM format.')],
    request: (_inv, v) => get(`/api/wrapped/${q(v.month)}`),
  },
  {
    path: 'wrapped make',
    description: 'Make the page about a month with an agent. This uses its tokens.',
    inputs: [
      id('month', 'MONTH', 'In YYYY-MM format.'),
      need('agent', '--agent <AGENT>', 'The agent program that writes it.'),
      ZONE(),
    ],
    request: (_inv, v) =>
      post(`/api/wrapped/${q(v.month)}`, { zone: v.zone ?? home_zone(), agent: v.agent }),
  },
  {
    path: 'page press',
    description: 'Press a button on the page of a Manager, of The Boss, or of Review.',
    inputs: [
      id('page', 'MANAGER_ID', 'Or chief, or review.'),
      id('button', 'BUTTON'),
      may('answer', '--answer <TEXT>', 'The words for a button that asks for them.'),
    ],
    request: (_inv, v) =>
      post(
        `/api/managers/${v.page === 'review' ? 'chief/review-page' : q(v.page)}/buttons/${q(v.button)}/press`,
        { press_id: randomUUID(), answer: v.answer ?? '' },
      ),
  },
  // Chats
  {
    path: 'conversation stop',
    description: 'Stop the running turn of a chat.',
    inputs: [CONVERSATION()],
    request: (_inv, v) => post(conversation(v) + '/interrupt'),
  },
  {
    path: 'conversation waiting',
    description: 'Read the questions of the agent and the messages that wait in a chat.',
    inputs: [CONVERSATION()],
    request: (_inv, v) => get(conversation(v)),
    shown: ({ open_questions, held_prompts }) => ({ open_questions, held_prompts }),
  },
  {
    path: 'conversation answer',
    description:
      'Answer the question that waits, from JSON {QUESTION_ID: [ANSWER]}. The User answers an approval.',
    inputs: [
      CONVERSATION(),
      need('request_id', '--request <REQUEST_ID>', 'The ID from conversation waiting.'),
      json_body(),
    ],
    request: async (inv, v) =>
      post(conversation(v) + '/user-input-answers', {
        request_id: v.request_id,
        answers: Object.fromEntries(
          Object.entries(await read_json_input(inv, 'answers')).map(([question, answers]) => [
            question,
            { answers },
          ]),
        ),
      }),
  },
  {
    path: 'conversation decline',
    description: 'Decline the question that waits in a chat.',
    inputs: [
      CONVERSATION(),
      need('request_id', '--request <REQUEST_ID>', 'The ID from conversation waiting.'),
    ],
    request: (_inv, v) =>
      post(conversation(v) + '/user-input-declines', { request_id: v.request_id }),
  },
  {
    path: 'conversation drop-waiting',
    description: 'Take back a message that waits in a chat.',
    inputs: [CONVERSATION(), HELD()],
    request: (_inv, v) => remove(`${conversation(v)}/held-prompts/${q(v.waiting_id)}`),
  },
  {
    path: 'conversation send-waiting',
    description: 'Send a message that waits in a chat now.',
    inputs: [
      CONVERSATION(),
      HELD(),
      option('mode', '--mode <MODE>', choice(['send_now', 'steer']), {
        default: 'steer',
        description: 'send_now stops the running turn. steer adds it to the turn.',
      }),
    ],
    request: (_inv, v) =>
      post(`${conversation(v)}/held-prompts/${q(v.waiting_id)}/promote`, { mode: v.mode }),
  },
  {
    path: 'ticket use-account',
    description: 'Go on in the chat of a Worker with another account. It takes your next message.',
    inputs: [id('agent_id', 'TICKET_ID'), ...USE_ACCOUNT()],
    request: use_account('tickets'),
  },
  {
    path: 'manager use-account',
    description: 'Go on in the chat of a Manager with another account. It takes your next message.',
    inputs: [id('agent_id', 'MANAGER_ID'), ...USE_ACCOUNT()],
    request: use_account('managers'),
  },
  // Settings of agents
  {
    path: 'chief configure',
    description: 'Change the agent program, model, reasoning effort or account of The Boss.',
    inputs: [...CHOICE(), ACCOUNT()],
    request: async (inv, v) => ({
      method: 'PUT',
      path: '/api/managers/chief/launch-defaults',
      body: await chosen_with_account(inv, v),
    }),
  },
  {
    path: 'chief look',
    description: 'Change the picture and the color of The Boss.',
    inputs: LOOK(),
    request: (_inv, v) => ({
      method: 'PATCH',
      path: '/api/managers/chief',
      body: look(v),
    }),
  },
  {
    path: 'manager look',
    description: 'Change the picture and the color of a Manager.',
    inputs: [id('manager_id', 'MANAGER_ID'), ...LOOK()],
    request: (_inv, v) => ({
      method: 'PATCH',
      path: `/api/managers/${q(v.manager_id)}`,
      body: look(v),
    }),
  },
  {
    path: 'manager defaults',
    description: 'Change the agent program, model and account that a new Manager gets.',
    inputs: [...CHOICE(), ACCOUNT()],
    request: async (inv, v) => ({
      method: 'PUT',
      path: '/api/managers/launch-defaults',
      body: await chosen_with_account(inv, v),
    }),
  },
  {
    path: 'worker-type configure',
    description: 'Change the agent program, model and reasoning effort of a Worker type.',
    inputs: [TYPE(), ...CHOICE(), ACCOUNT()],
    request: async (inv, v) => {
      const { send } = await http();
      return {
        method: 'PUT',
        path: `/api/workers/${q(v.worker_type)}/launch-defaults`,
        body: {
          ...(await chosen_with_account(inv, v)),
          edited_from: (await send(inv, 'GET', `/api/workers/${q(v.worker_type)}`)).settings
            .launch_defaults,
        },
      };
    },
  },
  {
    path: 'project from-github',
    description:
      'Create projects from JSON {repositories: [{full_name, default_branch, account_id}], together?}.',
    inputs: [json_body()],
    request: async (inv) =>
      post('/api/github/projects', await read_json_input(inv, 'repositories')),
  },
];

const BY_PATH = new Map(USER_COMMANDS.map((command) => [command.path, command]));
export const user_command = (path: readonly string[]): UserCommand | undefined =>
  BY_PATH.get(path.join(' '));

export async function run_user_command(
  inv: Invocation,
  command: UserCommand,
): Promise<CommandResult> {
  const { send } = await http();
  const { emit } = await import('./measure_io.ts');
  const { method, path, params, body } = await command.request(inv, inv.values);
  const answer = await send(inv, method, path, { params, json_body: body });
  return emit(command.shown?.(answer) ?? answer ?? { ok: true }, inv);
}
