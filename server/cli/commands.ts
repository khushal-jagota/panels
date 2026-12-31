import { NO_FURTHER_REVIEW } from '../shared/identity.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
/** Runtime handlers load only after selection. */
import {
  CliCommand,
  argument,
  option,
  text,
  boolean,
  uuid,
  integer,
  choice,
  readable_path,
  readable_file,
  type Audience,
} from './declarations.ts';
import { MAC_SOURCES, SEARCH_SERVICES } from '../memory/contracts.ts';
import { TICKET_NEEDS } from '../tickets/contracts.ts';
import { SEARCH_SENDER_KINDS, SEARCH_SORTS } from '../conversation/search/contracts.ts';

const json_output = (key = 'as_json') =>
  option(key, '--json', boolean, { default: false, description: 'Print the result as JSON.' });
const json_input = () =>
  option('input_json', '--input-json <FILE>', readable_file, {
    description: 'Read the JSON object from this file, or - for stdin. Default: stdin.',
  });
const out_folder = () =>
  option('out', '--out <DIR>', text, {
    description: 'Save the images in this folder. Default: TMPDIR.',
  });
const text_input = (inline: 'message' | 'value' = 'message') => [
  inline === 'message'
    ? option('message', '--message <TEXT>', text, { description: 'Use this text.' })
    : option('value', '--value <TEXT>', text, { description: 'Set the field to this text.' }),
  option('body_file', '--body-file <FILE>', readable_file, {
    description: 'Read the text from this file, or - for stdin. Default: stdin.',
  }),
];
const limit_input = (max: number, default_limit = DEFAULT_LIST_LIMIT, description = '') =>
  option('limit', '--limit <INTEGER>', integer(1, max), {
    default: default_limit,
    description: `${description} From 1 to ${max}.`.trim(),
  });
const page_inputs = () => [
  option('limit', '--limit <INTEGER>', integer(1), { default: DEFAULT_LIST_LIMIT }),
  option('offset', '--offset <INTEGER>', integer(0), { default: 0 }),
];
const MANAGER_ID = () => argument('manager_id', '<MANAGER_ID>', text);
const TICKET_FIELDS =
  'Text and JSON show ticket_status (workflow status), machine_id (assigned machine), and blocked (whether an active blocker exists).';
const TICKET_ID = () => argument('ticket_id', '<TICKET_ID>', text);

export function create_commands(environment: NodeJS.ProcessEnv = {}): CliCommand {
  const root = new CliCommand(
    [],
    'Read and change Regular Staff work: Tickets, Managers, pages, and data.',
  );
  const by_path = new Map<string, CliCommand>([['', root]]);
  const group_audiences = new Map<string, Audience>();
  const group = (
    path: string,
    description: string,
    audience: Audience | null = null,
    settings: { hidden?: boolean } = {},
  ) => {
    const words = path.split(' ');
    const current = new CliCommand(words, description);
    by_path.get(words.slice(0, -1).join(' '))!.addCommand(current, settings);
    by_path.set(path, current);
    if (audience) group_audiences.set(path, audience);
    return current;
  };
  const command = (
    path: string,
    description: string,
    inputs: Parameters<CliCommand['addInputs']>[0] = [],
    settings: { audience?: Audience; hidden?: boolean } = {},
  ) => {
    const words = path.split(' ');
    const current = new CliCommand(words, description).addInputs(inputs, environment);
    const audience = settings.audience ?? group_audiences.get(words.slice(0, -1).join(' '));
    if (audience === undefined) throw new Error(`command has no audience: ${path}`);
    current.audience = audience;
    by_path.get(words.slice(0, -1).join(' '))!.addCommand(current, { hidden: settings.hidden });
    by_path.set(path, current);
    return current;
  };

  command(
    'api',
    "Call a Regular Staff API path with this conversation's credential.",
    [
      argument('method', '<METHOD>', text),
      argument('path', '<PATH>', text),
      option('input_json', '--input-json <FILE>', readable_file, {
        description: 'Send the JSON body in this file, or - for stdin.',
      }),
      json_output(),
    ],
    { audience: 'everyone', hidden: true },
  );

  const daily_time = 'Use server-local 24-hour HH:MM with digits 0–9.';
  group('account', 'Read the accounts of each agent program.', 'everyone');
  command(
    'account list',
    'List accounts, where each is signed in, and how much is left. It refreshes old figures first.',
    [json_output()],
  );
  group('agent', 'Read staff activity.', 'everyone');
  command('agent list', 'List active staff and their current activity.', [json_output()]);
  group('attention', 'Read where User involvement went over selected dates.', 'data');
  command('attention setup-collection', 'Set up daily collection of attention figures.', [
    option('project_id', '--project <TEXT>', text, { required: true }),
    option('database_path', '--database-path <PATH>', readable_path('any', false), {
      description:
        'Absolute database path on the Regular Staff server, read-only during collection.',
      required: true,
    }),
    option('local_time', '--local-time <TEXT>', text, {
      default: '00:05',
      description: daily_time,
    }),
    json_output(),
  ]);
  command('attention summary', 'Compare recorded User involvement with the preceding date range.', [
    option('first_date', '--first-date <TEXT>', text, {
      description: 'First inclusive local date (YYYY-MM-DD). Default: seven dates ago.',
    }),
    option('last_date', '--last-date <TEXT>', text, {
      description: 'Last inclusive local date (YYYY-MM-DD). Default: today.',
    }),
    option('group_by', '--group-by <CHOICE>', choice(['project', 'manager', 'ticket']), {
      default: 'project',
    }),
    option('project_id', '--project <TEXT>', text, {}),
    option('manager_id', '--manager <TEXT>', text, {}),
    option('ticket_id', '--ticket <TEXT>', text, {}),
    option('chief', '--chief', boolean, { default: false }),
    option(
      'sort',
      '--sort <CHOICE>',
      choice(['owner_messages', 'owner_approvals', 'approval_wait_seconds']),
      { default: 'owner_messages' },
    ),
    option('limit', '--limit <INTEGER>', integer(), { default: DEFAULT_LIST_LIMIT }),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);

  group('connection', 'Read why live streams and client connections closed.', 'data');
  command(
    'connection records',
    'List connection records or reported failures by time and device.',
    [
      option('failures', '--failures', boolean, {
        description: 'Show machine and desktop failures with current contact and support.',
      }),
      option('machine', '--machine <NAME>', text, {
        description: 'Narrow --failures to this machine name.',
      }),
      option('desktop', '--desktop <NAME>', text, {
        description: 'Narrow --failures to this desktop name.',
      }),
      option('since', '--since <TIME>', text, {
        description:
          'Start of the window: an ISO time with an offset, or an age such as 30m, 24h, 7d. Default: 24h.',
      }),
      option('until', '--until <TIME>', text, {
        description: 'End of the window, in the same forms. Default: now.',
      }),
      option('device_id', '--device-id <TEXT>', text, {
        description: 'Only this device, from the X-Panels-Client identity.',
      }),
      limit_input(500, 100, 'Newest rows kept for each kind, shown oldest first.'),
      json_output(),
    ],
  );

  group('conversation', 'Find messages in past conversations.', 'everyone');
  command(
    'conversation cancellations',
    'Read why turns were cancelled in a conversation.',
    [
      argument('conversation_id', '<CONVERSATION_ID>', text),
      limit_input(100),
      option('offset', '--offset <COUNT>', integer(0), { default: 0 }),
      json_output(),
    ],
    { audience: 'supervisor' },
  );
  command('conversation search', 'Search past messages in conversations you can access.', [
    option('query', '--query <TEXT>', text, {
      description: 'Search words, quoted phrases, or prefixes ending in *.',
      required: true,
    }),
    option('from', '--from <ROLE>', choice([...SEARCH_SENDER_KINDS]), {
      description: 'Filter by sender role.',
    }),
    option('since', '--since <DATE>', text, {
      description: 'First included UTC date (YYYY-MM-DD).',
    }),
    option('before', '--before <DATE>', text, {
      description: 'First excluded UTC date (YYYY-MM-DD).',
    }),
    limit_input(100),
    option('sort', '--sort <ORDER>', choice([...SEARCH_SORTS]), {
      description: 'Order by relevance (default) or newest.',
    }),
    option('cursor', '--cursor <TOKEN>', text, { description: 'Continue the same search.' }),
    json_output(),
  ]);

  group(
    'credential',
    'List and request saved keys by name. Only a running command reads a value.',
    'data',
  );
  command('credential list', 'List credential names and metadata without secret values.', [
    limit_input(100),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command(
    'credential read',
    'Print one credential value for a running command stage that declares its name. Agents cannot read values.',
    [
      argument('name', '<NAME>', text, {}),
      option('field', '--field <NAME>', text, {
        description: 'The value to print from a fields or basic credential.',
      }),
    ],
  );
  command('credential rename', 'Rename a credential without exposing its value.', [
    argument('credential_id', '<CREDENTIAL_ID>', text, {}),
    option('name', '--name <TEXT>', text, { required: true }),
    option('expected_revision', '--expected-revision <INTEGER>', integer(1), { required: true }),
    json_output(),
  ]);
  command(
    'credential request',
    'Ask the User for a named key in this conversation. Use it when a program needs the key itself, such as a website, or when `panels service` does not know the service.',
    [
      option('request_id', '--request-id <UUID>', uuid, { required: true }),
      option('name', '--name <TEXT>', text, { required: true }),
      option('provider', '--provider <TEXT>', text, { required: true }),
      option('use_context', '--use <TEXT>', text, { required: true }),
      option('auth_kind', '--auth-kind <CHOICE>', choice(['bearer', 'header', 'fields']), {
        required: true,
      }),
      option('header_name', '--header-name <TEXT>', text, {}),
      option('field_names', '--field <NAME>', text, {
        description: 'A named value for --auth-kind fields. Repeat for each field.',
        repeat: true,
      }),
      option('file_field_names', '--file-field <NAME>', text, {
        description:
          'A named value the User enters from a file, such as a .p8 key. Repeat for each.',
        repeat: true,
      }),
      option('help_hint', '--help-text <TEXT>', text, {}),
      option('help_url', '--help-url <TEXT>', text, {}),
      option('replace_id', '--replace-id <TEXT>', text, {}),
      option('expected_revision', '--expected-revision <INTEGER>', integer(1), {}),
      json_output(),
    ],
  );

  group(
    'agent-sign-in',
    'Sign in one time at the home for the agents of machines without their own sign-in.',
    'data',
  );
  const SIGN_IN_AGENT = () => argument('backend', '<AGENT>', text, {});
  command('agent-sign-in list', 'Show the agents that the home can keep a sign-in for.', [
    json_output(),
  ]);
  command('agent-sign-in start', 'Print the link that the User opens to sign in.', [
    SIGN_IN_AGENT(),
    option('another_account', '--another-account', boolean, {
      default: false,
      description: 'Use another account than the last one.',
    }),
    json_output(),
  ]);
  command(
    'agent-sign-in finish',
    'Finish the sign-in with the address where the browser ended. Give it on stdin.',
    [SIGN_IN_AGENT(), ...text_input('value'), json_output()],
  );
  command(
    'agent-sign-in key',
    'Test and save the key that the User made for one agent. Give it on stdin.',
    [
      SIGN_IN_AGENT(),
      option('body_file', '--body-file <FILE>', readable_file, {
        description: 'Read the key from this file, or - for stdin. Default: stdin.',
      }),
      json_output(),
    ],
  );
  command('agent-sign-in sign-out', 'End the sign-in of the home for one agent.', [
    SIGN_IN_AGENT(),
    json_output(),
  ]);

  group('service', 'Use the services that the User connected, such as mail or a calendar.', 'data');
  const SERVICE_ACCOUNT = () =>
    argument('account', '<SERVICE_OR_ACCOUNT>', text, {
      description: 'The service, or the account ID when a service has more than one account.',
    });
  const SCRIPT = () =>
    option('script', '--script <FILE>', readable_path('file', true), {
      description:
        'The script that sends this. The User approves a script once for one account. A changed script asks again.',
    });
  command('service list', 'List the connected accounts and what each one allows.', [json_output()]);
  command(
    'service search',
    'Search first for any outside service. Describe the operation in a few words. If none of the actions fits, search inside the service with --service and other words before saying the task is impossible.',
    [
      argument('query', '<WORDS>', text, {}),
      option('service', '--service <SERVICE>', text, { description: 'Search only this service.' }),
      json_output(),
    ],
  );
  command('service tools', 'List tools for one account or preview a service before sign-in.', [
    SERVICE_ACCOUNT(),
    option('search', '--search <TEXT>', text, { description: 'Only tools with these words.' }),
    option('tool', '--tool <NAME>', text, { description: 'Show one tool and its input.' }),
    json_output(),
  ]);
  command(
    'service run',
    'Run one tool with a JSON input. If the User must allow it, the card stays open and Regular Staff does it after the answer.',
    [
      SERVICE_ACCOUNT(),
      argument('tool', '<TOOL>', text, {}),
      json_input(),
      SCRIPT(),
      json_output(),
    ],
  );
  command(
    'service direct',
    'Send one request to a service outside its list of tools. Use the tool instead if one does the same thing. The input has method, endpoint, and optionally query, headers and body.',
    [SERVICE_ACCOUNT(), json_input(), SCRIPT(), json_output()],
  );
  command(
    'service as',
    'Run git or gh with one GitHub account. Use it only if the wrong account was used.',
    [
      argument('account', '<ACCOUNT>', text, {
        description: 'The name or the ID of the account in `panels service list`.',
      }),
      argument('program', '<PROGRAM...>', text, {
        description: 'The command after --, for example: -- git push origin fix',
      }),
    ],
  );
  command(
    'service file',
    'Give a file to the home for a tool. Put the printed object in the input of the tool. A file that a tool gives back has a link for `panels file get`.',
    [argument('path', '<FILE>', readable_path('file', true), {}), json_output()],
  );
  command('service request', 'Ask the User to connect a service or to sign in again.', [
    argument('service', '<SERVICE>', text, {}),
    option('reason', '--reason <TEXT>', text, {
      required: true,
      description: 'What you need it for, in one short sentence.',
    }),
    json_output(),
  ]);
  command('service result', 'Print the result of an action that the User allowed.', [
    argument('card_id', '<CARD_ID>', text, {}),
    json_output(),
  ]);
  command(
    'service permissions',
    'Change what an account allows. Only The Boss and the User can do this.',
    [
      SERVICE_ACCOUNT(),
      option('permission', '--set <CHOICE>', choice(['none', 'changes', 'custom']), {
        description: 'none: no permissions. changes: ask before changes. custom: for each tool.',
      }),
      ...(['allow', 'ask', 'off'] as const).map((tool_choice) =>
        option(tool_choice, `--${tool_choice} <TOOL>`, text, {
          description: `Under custom, set this tool to ${tool_choice}. Repeat for each tool.`,
          repeat: true,
        }),
      ),
      json_output(),
    ],
  );

  group('dataset', 'Define datasets and read their dated rows.', 'data');
  command('dataset create', 'Create a dataset from a JSON definition.', [
    json_input(),
    json_output(),
  ]);
  command('dataset edit', 'Change a dataset from a JSON object with expected_revision.', [
    argument('dataset_id', '<DATASET_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command('dataset list', 'List dataset definitions.', [
    option('project_id', '--project-id <TEXT>', text, {}),
    option('source_id', '--source-id <TEXT>', text, {}),
    limit_input(100),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command(
    'dataset read',
    'Read dated rows from a JSON request {dataset_ids, first_date, last_date, limit?}.',
    [json_input(), json_output()],
  );
  command('dataset show', 'Show one dataset definition.', [
    argument('dataset_id', '<DATASET_ID>', text, {}),
    json_output(),
  ]);

  const environment_inputs = (kinds: string[]) => [
    option('kind', '--kind <CHOICE>', choice(kinds), { required: true }),
    option('instance_id', '--instance-id <TEXT>', text, {}),
    option('environment_root', '--environment-root <PATH>', readable_path('any', false), {
      required: true,
    }),
    option('port', '--port <INTEGER>', integer(), {}),
    option(
      'credentials_env_file',
      '--credentials-env-file <PATH>',
      readable_path('any', false),
      {},
    ),
    option('repository_roots', '--repository-root <DIRECTORY>', readable_path('directory', true), {
      repeat: true,
    }),
  ];
  group('environment', 'Prepare and run isolated Regular Staff environments.', 'host');
  command('environment app-build', 'Build and validate one host-native app at an exact SHA.', [
    option('source_root', '--source-root <DIRECTORY>', readable_path('directory', true), {
      required: true,
    }),
    option('requested_sha', '--requested-sha <TEXT>', text, { required: true }),
    option('candidate_app', '--candidate-app <DIRECTORY>', readable_path('directory', false), {
      required: true,
    }),
  ]);
  command('environment app-identity', 'Print the validated SHA of one app directory.', [
    option('app', '--app <DIRECTORY>', readable_path('directory', true), { required: true }),
  ]);
  command(
    'environment backup',
    'Create one verified snapshot of the database and the managed-file tree.',
    [
      option('source_db', '--source-db <FILE>', readable_path('file', true), { required: true }),
      option('backup_dir', '--backup-dir <DIRECTORY>', readable_path('directory', false), {
        required: true,
      }),
      option('deployed_revision', '--deployed-revision <TEXT>', text, { required: true }),
    ],
  );
  command(
    'environment backup-current',
    'Back up an installed home now. By default use data/planner.db and data/backups beside the app.',
    [
      option('source_db', '--source-db <FILE>', readable_path('file', true)),
      option('backup_dir', '--backup-dir <DIRECTORY>', readable_path('directory', false)),
      option('current_app', '--current-app <DIRECTORY>', readable_path('directory', true), {
        required: true,
      }),
    ],
  );
  command(
    'environment cleanup',
    'Inspect or safely maintain host-local Regular Staff state (dry run by default).',
    [
      option('apply', '--apply', boolean, {
        default: false,
        description: 'Apply a fresh, immediately re-proven inventory.',
      }),
      json_output(),
    ],
  );
  command(
    'environment inspect',
    'Inspect one environment instance without exposing credential values.',
    [...environment_inputs(['live', 'staging']), json_output('json_output')],
  );
  command('environment prepare', 'Materialize one isolated environment instance.', [
    ...environment_inputs(['live', 'staging']),
    json_output('json_output'),
  ]);
  command('environment remove', 'Remove the stopped staging environment.', [
    ...environment_inputs(['staging']),
    json_output('json_output'),
  ]);
  command('environment reset', 'Rebuild staging fake state while keeping its prepared identity.', [
    ...environment_inputs(['staging']),
    json_output('json_output'),
  ]);
  command(
    'environment restore',
    "Restore a verified snapshot's database and files into a stopped live environment.",
    [
      option('snapshot', '--snapshot <DIRECTORY>', readable_path('directory', true), {
        required: true,
      }),
      option('destination_db', '--destination-db <FILE>', readable_path('file', false), {
        required: true,
      }),
      option('live_stopped', '--live-stopped', boolean, { required: true }),
    ],
  );
  command(
    'environment take-over-machines',
    'Make this stopped home the one that its machines accept. Stop every other copy of it first.',
    [
      option('database', '--database <FILE>', readable_path('file', true), { required: true }),
      option('live_stopped', '--live-stopped', boolean, { required: true }),
      option('yes', '--yes', boolean, {
        default: false,
        description: 'Confirm that no other copy of this home runs.',
      }),
    ],
  );
  command('environment run', 'Replace this process with panels serve for one prepared instance.', [
    ...environment_inputs(['staging']),
    option('test_mode', '--test-mode', boolean, { default: false, hidden: true }),
  ]);
  command(
    'environment status',
    'Collect a local operational snapshot without contacting the HTTP server.',
    [json_output()],
  );

  group('executor', 'Run a Regular Staff executor on this machine.', 'host');
  command(
    'executor credential',
    'Install a registration or replacement credential into this executor root.',
    [option('source', '--file <FILE>', readable_path('file', true), { required: true })],
  );
  command(
    'executor health',
    "Print this executor's identity, process, last accepted lease, and any refusal.",
  );
  command(
    'executor permissions',
    'Show the access this executor needs. Only --check touches the directories.',
    [
      option('workspace', '--workspace <TEXT>', text, { required: true }),
      option('output', '--output <TEXT>', text, { required: true }),
      option('check', '--check', boolean, {
        default: false,
        description: 'Authorize the stated directory read and temporary output check.',
      }),
    ],
  );
  command('executor quiesce', 'Ask the running executor to stop taking new work.', [
    option('exit_when_ready', '--exit-when-ready', boolean, { default: false }),
  ]);
  command('executor retry', 'Look up the receipt of one earlier submission.', [
    argument('submission_id', '<SUBMISSION_ID>', text, {}),
    json_output(),
  ]);
  command('executor server-address', 'Check and save the HTTPS address of this machine’s server.', [
    option('url', '--url <URL>', text, { required: true }),
  ]);
  command(
    'executor link',
    'Carry the requests of this machine over the link that its home opens.',
    [
      option('listen', '--listen <ADDRESS:PORT>', text, { required: true }),
      option('socket', '--socket <PATH>', text, { required: true }),
    ],
  );
  command('executor run', 'Run the executor service for one registered machine.', [
    option('executor_id', '--executor-id <TEXT>', text, { required: true }),
    option('application_revision', '--application-revision <TEXT>', text, { required: true }),
    option('panels_server_url', '--panels-server-url <TEXT>', text, { required: true }),
  ]);

  group('machine', 'Read and register named execution destinations.', 'data');
  command('machine models', 'List enabled models from the installed tools on a machine.', [
    argument('machine_id', '<MACHINE_ID>', text, {}),
    json_output(),
  ]);
  command('machine list', 'List destination machines and whether each is available.', [
    json_output(),
  ]);
  command(
    'machine move-work',
    'Move work under you to a machine with a fresh conversation.',
    [
      argument('machine_id', '<MACHINE_ID>', text, {}),
      option('ticket_id', '--ticket <TEXT>', text, {}),
      option('manager_id', '--manager <TEXT>', text, {}),
      option('chief', '--chief', boolean, { default: false }),
      option('everything', '--everything', boolean, { default: false }),
      json_output(),
    ],
    { audience: 'supervisor' },
  );
  command(
    'machine follow-move',
    'Follow a recorded move or read its final result.',
    [argument('operation_id', '<MOVE_ID>', text, {}), json_output()],
    { audience: 'supervisor' },
  );
  command(
    'machine register',
    'Register an extra machine and print its credential once.',
    [argument('name', '<NAME>', text, {}), json_output()],
    { audience: 'host' },
  );
  command(
    'machine join-command',
    "Register a machine, or the server's own machine code with --server-machine, and print its private join command.",
    [
      argument('name', '[NAME]', text, {}),
      option('home_url', '--home <TEXT>', text, { required: true }),
      option('server_machine', '--server-machine', boolean, {
        default: false,
        description:
          "Join the machine code on the server's own machine with the home identity. Use the local executor link socket as --home. This replaces the earlier home credential, so machine code that holds it is cut off until it gets the new one.",
      }),
    ],
    { audience: 'host' },
  );
  command(
    'machine replace-credential',
    'Revoke the credential of a machine and print its replacement once.',
    [argument('machine_id', '<MACHINE_ID>', text, {}), json_output()],
    { audience: 'host' },
  );

  group('chief', 'Change The Boss.', 'supervisor');
  command(
    'chief reset',
    'Start a fresh session for The Boss. It keeps its files and notes but loses its chat context.',
    [json_output()],
  );
  group('manager', 'Read and change Managers.', 'supervisor');
  group('manager artifact', "Read and write a Manager's own artifacts.", 'supervisor');
  command('manager artifact delete', 'Delete one Manager artifact.', [
    MANAGER_ID(),
    argument('artifact_path', '<ARTIFACT_PATH>', text, {}),
    json_output(),
  ]);
  command('manager artifact list', 'List the openable artifact paths of a Manager.', [
    MANAGER_ID(),
    json_output(),
  ]);
  command('manager artifact read', 'Print one Manager artifact as exact text.', [
    MANAGER_ID(),
    argument('artifact_path', '<ARTIFACT_PATH>', text, {}),
    json_output(),
  ]);
  command('manager artifact write', 'Write one Manager artifact.', [
    MANAGER_ID(),
    argument('artifact_path', '<ARTIFACT_PATH>', text, {}),
    ...text_input(),
    json_output(),
  ]);
  command('manager create', 'Create one Manager.', [
    option('title', '--title <TEXT>', text, { description: 'Manager title.', required: true }),
    option('project', '--project <TEXT>', text, { description: 'Project name. Default: none.' }),
    option('project_id', '--project-id <TEXT>', text, { description: 'Project id.' }),
    option('backend', '--backend <BACKEND>', text, {
      description: 'Backend for its conversation.',
    }),
    option('model', '--model <MODEL>', text, { description: 'Model on that backend.' }),
    option('reasoning_effort', '--reasoning-effort <TEXT>', text, {
      description: 'Reasoning effort, for a model that takes one.',
    }),
    option('account', '--account <NAME>', text, {
      description:
        'Account of that backend, by name (panels account list). Default: the default account.',
    }),
    option('frame_file', '--frame-file <FILE>', readable_file, {
      description:
        'What the User wants, in their words, from this file or - for stdin. It goes into the instructions that the Manager keeps in its folder.',
    }),
    json_output(),
  ]);
  command('manager configure', "Change a Manager's backend, model, reasoning effort, or account.", [
    MANAGER_ID(),
    option('backend', '--backend <BACKEND>', text, {
      description: 'Backend for its conversation.',
    }),
    option('model', '--model <MODEL>', text, { description: 'Model on that backend.' }),
    option('reasoning_effort', '--reasoning-effort <TEXT>', text, {
      description: 'Reasoning effort, for a model that takes one.',
    }),
    option('account', '--account <NAME>', text, {
      description: 'Account for its next conversation, by name (panels account list).',
    }),
    json_output(),
  ]);
  command(
    'manager archive',
    'Stop a Manager and all its Workers, and keep them together. No Ticket moves. User and The Boss only. Restore brings them all back.',
    [MANAGER_ID(), json_output()],
  );
  command('manager delete', 'Delete one Manager permanently. User and The Boss only.', [
    MANAGER_ID(),
    option('tickets_to', '--tickets-to <HOLDER>', text, {
      description:
        'Who takes its Tickets, open and done: chief for The Boss, or a Manager id. Their Workers keep going.',
    }),
    option('delete_tickets', '--delete-tickets', boolean, {
      default: false,
      description:
        'Delete its Tickets too. This stops their Workers and removes files and unpushed work.',
    }),
    option('yes', '--yes', boolean, {
      default: false,
      description: 'Confirm the permanent deletion.',
    }),
    json_output(),
  ]);
  command(
    'manager list',
    'List active Managers and the needs of their Tickets.',
    [
      option('search', '--search <TEXT>', text, { description: 'Find a Manager by title.' }),
      option('settled', '--settled', boolean, {
        default: false,
        description: 'Show settled Managers only.',
      }),
      option('all', '--all', boolean, {
        default: false,
        description: 'Show active and settled Managers.',
      }),
      option('archived', '--archived', boolean, {
        default: false,
        description: 'Show archived Managers only.',
      }),
      option('project', '--project <TEXT>', text, { description: 'Only this project name.' }),
      option('project_id', '--project-id <TEXT>', text, { description: 'Only this project id.' }),
      ...page_inputs(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command('manager order', 'Move a Manager in the shared sidebar order. User and The Boss only.', [
    MANAGER_ID(),
    option('before', '--before <MANAGER_ID>', text, {
      description: 'Place before this Manager. Choose exactly one of --before or --after.',
    }),
    option('after', '--after <MANAGER_ID>', text, {
      description:
        'Place after this Manager. New Managers append. Settled Managers retain their position.',
    }),
    json_output(),
  ]);
  command('manager request-recap', 'Ask a Manager below you for a fresh recap.', [
    MANAGER_ID(),
    json_output(),
  ]);
  command(
    'manager reset',
    'Start a fresh session for a Manager. It keeps its files and notes but loses its chat context.',
    [MANAGER_ID(), json_output()],
  );
  command('manager restore', 'Return an archived Manager to active. User and The Boss only.', [
    MANAGER_ID(),
    json_output(),
  ]);
  command('manager set', 'Change one Manager field.', [
    MANAGER_ID(),
    argument('field', '<FIELD>', choice(['project', 'project-id', 'recap', 'title']), {}),
    ...text_input('value'),
    option('clear', '--clear', boolean, { default: false, description: 'Clear a nullable field.' }),
    json_output(),
  ]);
  command('manager settle', 'Mark a Manager settled, or active again with --active.', [
    MANAGER_ID(),
    option('active', '--active', boolean, {
      default: false,
      description: 'Return the Manager to active.',
    }),
    json_output(),
  ]);
  command(
    'manager show',
    'Read one Manager, or your own, with its visible page and Ticket needs.',
    [
      argument('manager_id', '[MANAGER_ID]', text, {}),
      argument('part_names', '[PART_NAMES...]', text, {
        description: 'Parts to print: recap.',
      }),
      json_output(),
    ],
    { audience: 'everyone' },
  );

  group('measure', 'Define measures and read their dated values.', 'data');
  command('measure create', 'Create a measure from a JSON definition.', [
    json_input(),
    json_output(),
  ]);
  command('measure delete', 'Delete a measure that nothing depends on.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_output(),
  ]);
  command('measure edit', 'Change a measure from a JSON object with expected_revision.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command('measure list', 'List measure definitions.', [
    option('project_id', '--project-id <TEXT>', text, {}),
    option('source_id', '--source-id <TEXT>', text, {}),
    limit_input(100),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command('measure manual-state', "Read a manual measure's state for today or one date.", [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    option('selected_date', '--date <TEXT>', text, {}),
    json_output(),
  ]);
  command('measure manual-write', 'Replace or increment a manual value from a JSON request.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command(
    'measure read',
    'Read dated values from a JSON request {measure_ids, first_date, last_date, limit?}.',
    [json_input(), json_output()],
  );
  command('measure schema', 'Show the measure create schema, examples, and notes.', [
    json_output(),
  ]);
  command('measure show', 'Show one measure definition.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_output(),
  ]);

  group('package', 'Find, add and write packages. A package is a ready Manager.', 'supervisor');
  command('package list', 'List the packages that this Regular Staff installation can add.', [
    json_output(),
  ]);
  command('package show', 'Read everything in one package.', [
    argument('package_id', '<PACKAGE_ID>', text),
    json_output(),
  ]);
  command(
    'package add',
    'Add the Manager of a package and its types of Ticket. User and The Boss only.',
    [argument('package_id', '<PACKAGE_ID>', text), json_output()],
  );
  command('package guide', 'Print how a Manager turns itself into a package.', [json_output()]);
  command(
    'package draft',
    'Save your own package as a draft, from a folder. The User publishes it.',
    [argument('folder', '<FOLDER>', readable_path('directory', true)), json_output()],
  );

  group('schedule', 'Manage notes, Workers, scripts and chart times.', 'everyone');
  const scheduleName = () => argument('name', '<NAME>', text);
  const target = () => [
    scheduleName(),
    option('kind', '--kind <KIND>', choice(['wake', 'ticket', 'script', 'chart']), {
      description: 'Select wake, ticket, script or chart when names match.',
    }),
    option('id', '--id <ID>', text, {
      description: 'Select one of several matches by its ID from schedule list --json.',
    }),
  ];
  const every = () =>
    option('every', '--every <MINUTES>', integer(1), {
      description: 'Minutes between script checks. Use instead of a clock time.',
    });
  const testMemory = () =>
    option('memory', '--memory <JSON>', text, {
      description: 'Use this memory for the test. Default: the saved memory.',
    });
  command('schedule guide', 'Read how to write and test a scheduled script.', [json_output()]);
  command('schedule list', 'List notes, Workers, scripts and chart updates.', [json_output()]);
  command('schedule show', 'Read one schedule.', [...target(), json_output()]);
  command(
    'schedule test',
    'Try a script without sending news or saving memory. Model calls can cost money.',
    [scheduleName(), testMemory(), json_output()],
  );
  command(
    'schedule on',
    'Resume a schedule or start a tested script. Only the User can undo a User pause.',
    [...target(), json_output()],
  );
  command('schedule off', 'Pause future runs and keep the last result.', [
    ...target(),
    json_output(),
  ]);
  command(
    'schedule stop',
    'Delete a note or Worker schedule. Existing Workers continue.',
    [...target(), json_output()],
    { audience: 'supervisor' },
  );
  for (const action of ['create', 'edit']) {
    command(
      'schedule ' + action,
      action === 'create'
        ? 'Schedule a script. A Manager or The Boss can also schedule a note or Worker.'
        : 'Change future runs. For charts, supply one daily time in the home zone.',
      [
        ...(action === 'create' ? [scheduleName()] : target()),
        option('script', '--script <FILE>', readable_file, {
          description:
            'Read the script from this file, or - for stdin. Test changed text before use.',
        }),
        every(),
        option('once', '--once <DATE>', text, { description: 'One date in YYYY-MM-DD format.' }),
        option('daily', '--daily', boolean, { default: false }),
        option('weekly', '--weekly <DAYS>', text, {
          description: 'Weekdays, for example monday,thursday.',
        }),
        option('at', '--at <TIMES>', text, {
          description: 'Local times, for example 09:00,15:00,21:00.',
        }),
        option('zone', '--zone <ZONE>', text, {
          description: 'Time zone, for example Europe/London.',
        }),
        option('note', '--note <TEXT>', text, { description: 'Wake with this note.' }),
        json_input(),
        json_output(),
      ],
    );
  }
  group(
    'subagent',
    'Start a sub-agent of any program for a part of your work, next to the sub-agents of your own program.',
    'everyone',
  );
  const subagentId = () => argument('subagent_id', '<SUBAGENT_ID>', text);
  command(
    'subagent start',
    'Start a sub-agent in your folder. It sees only the task, not your chat, and its report comes to you as a message. It has your rights at most, and it cannot speak for you. You can have three at a time. Give each one its own files, so that they do not write over each other.',
    [
      option('backend', '--backend <BACKEND>', text, {
        required: true,
        description: 'The program. panels machine models lists them.',
      }),
      option('model', '--model <MODEL>', text, {
        description: 'Default: the default model of the program.',
      }),
      option('reasoning_effort', '--reasoning-effort <TEXT>', text),
      option('account', '--account <NAME>', text, {
        description: 'The account of the program. Default: its default account.',
      }),
      option('title', '--title <TEXT>', text, {
        required: true,
        description: 'What it does, in a few words. The User sees it in the chat.',
      }),
      ...text_input(),
      json_output(),
    ],
  );
  command(
    'subagent message',
    'Write to your sub-agent during its work, or give it more to do after its report. It remembers its work.',
    [subagentId(), ...text_input(), json_output()],
  );
  command('subagent stop', 'Stop your sub-agent. What it changed stays.', [
    subagentId(),
    json_output(),
  ]);
  command('subagent list', 'List your sub-agents and whether each one works now.', [json_output()]);
  group('watch', 'Look at connected services on a timer with a small script.', 'everyone');
  const watchName = () => argument('name', '<NAME>', text);
  command('watch guide', 'Read how to write a script, with an example.', [json_output()]);
  command('watch list', 'List your scripts, and the reads of all scripts by service.', [
    json_output(),
  ]);
  command('watch show', 'Read one script with its memory and its last test.', [
    watchName(),
    json_output(),
  ]);
  command('watch save', 'Save a new script, or change its text or its timer.', [
    watchName(),
    option('file', '--file <FILE>', readable_file, {
      description: 'Read the script from this file, or - for stdin.',
    }),
    every(),
    json_output(),
  ]);
  command('watch test', 'Run a script one time. It wakes nobody and saves nothing.', [
    watchName(),
    testMemory(),
    json_output(),
  ]);
  command('watch on', 'Put a script with a good test on its timer.', [watchName(), json_output()]);
  command('watch off', 'Take a script off its timer. It keeps its memory.', [
    watchName(),
    json_output(),
  ]);
  command('watch delete', 'Delete a script and its memory.', [watchName(), json_output()]);
  group('measure-source', 'Configure measure sources and their runs.', 'data');
  command('measure-source create', 'Create a measure source from a JSON definition.', [
    json_input(),
    json_output(),
  ]);
  command('measure-source delete', 'Delete a measure source that nothing depends on.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source list', 'List measure sources and their collection health.', [
    option('project_id', '--project-id <TEXT>', text, {}),
    limit_input(100),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command('measure-source request-run', 'Queue a run of a measure source from a JSON request.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command('measure-source run-show', 'Show one run, its failure details, and test candidates.', [
    argument('run_id', '<RUN_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source runs', 'List the runs of one measure source.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    limit_input(100),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command(
    'measure-source runtime',
    'Show the script helpers, context, and an executable example.',
    [json_output()],
  );
  command('measure-source schema', 'Show a measure-source request schema.', [
    argument('operation', '[OPERATION]', choice(['create', 'script', 'run']), {
      default: 'create',
    }),
    json_output(),
  ]);
  command(
    'measure-source set-responsible',
    'Set who answers for a measure source from a JSON object.',
    [argument('source_id', '<SOURCE_ID>', text, {}), json_input(), json_output()],
  );
  command(
    'measure-source set-schedule',
    `Set the daily schedule of a measure source from JSON. ${daily_time}`,
    [argument('source_id', '<SOURCE_ID>', text, {}), json_input(), json_output()],
  );
  command('measure-source show', 'Show the configuration and script revisions of a source.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source status', 'Show the collection health and current activity of a source.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source submit-script', 'Save a new script for a measure source from JSON.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);

  group('page', 'Read, edit, and preview the pages of Managers and The Boss.', 'data');
  command('page edit', 'Replace the page for a Manager or The Boss from a JSON object {page}.', [
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: "Edit this Manager's own page document.",
    }),
    option('chief', '--chief', boolean, {
      default: false,
      description: 'Edit the page for The Boss.',
    }),
    json_input(),
    json_output(),
  ]);
  command('page preview', 'Render the page for a Manager or The Boss as desktop and phone PNGs.', [
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: "Render this Manager's page.",
    }),
    option('chief', '--chief', boolean, {
      default: false,
      description: 'Render the page for The Boss.',
    }),
    out_folder(),
    json_output(),
  ]);
  command('page schema', 'Show the page edit envelope, document schema, and examples.', [
    json_output(),
  ]);
  command('page show', 'Read the saved page and page_revision for a Manager or The Boss.', [
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: "Read this Manager's own page document.",
    }),
    option('chief', '--chief', boolean, {
      default: false,
      description: 'Read the page for The Boss.',
    }),
    json_output(),
  ]);

  group('memory', 'Use the memory of this Regular Staff (GBrain), when it is on.', 'everyone');
  command('memory commands', 'List the commands of GBrain, or show one with its fields.', [
    argument('name', '[NAME]', text, {}),
    json_output(),
  ]);
  command('memory report', 'Show what a load included or skipped.', [
    argument('load', '<LOAD>', text, { required: true }),
    json_output(),
  ]);
  command('memory preview', 'Check a folder of past work without saving it.', [
    argument('folder', '<FOLDER>', text, { required: true }),
    json_output(),
  ]);
  command(
    'memory confirm',
    'Confirm the check for keys and passwords for this exact set. Only a Manager or The Boss can do this.',
    [
      argument('folder', '<FOLDER>', text, { required: true }),
      argument('digest', '<SHA256>', text, { required: true }),
      argument('report', '<REPORT>', text, { required: true }),
      json_output(),
    ],
  );
  command('memory use', 'Run one command of GBrain with its fields as a JSON object.', [
    argument('name', '<NAME>', text, { required: true }),
    json_input(),
    json_output(),
  ]);

  const for_the_boss = (words: string) => `${words} User and The Boss only.`;
  const change_input = (description: string) =>
    option('input_json', '--input-json <FILE>', readable_file, { description });
  command(
    'memory on',
    for_the_boss('Turn the memory on. The first time, choose two models before this.'),
    [json_output()],
  );
  command('memory off', for_the_boss('Turn the whole memory off. What it has stays.'), [
    json_output(),
  ]);
  command(
    'memory choices',
    'Show the state and the choices of the memory, or change the ones that you pass. Only the User and The Boss can change them.',
    [
      option('notes_model', '--notes-model <AGENT[/MODEL]>', text, {
        description: 'The small model that reads finished work. Without MODEL, the newest one.',
      }),
      option('memory_model', '--memory-model <AGENT[/MODEL]>', text, {
        description: 'The middle model that writes the pages. Without MODEL, the newest one.',
      }),
      option('only_my_taste', '--only-my-taste <BOOLEAN>', boolean, {
        description:
          'Make no lessons about jobs and do not change the guidance. Notes of finished work stay.',
      }),
      option('saves_during_chat', '--save-during-chats <BOOLEAN>', boolean, {
        description: 'Let agents save facts and decisions while they talk.',
      }),
      option('brings_at_start', '--pages-at-start <BOOLEAN>', boolean, {
        description: 'Bring pages when a conversation starts or is compacted.',
      }),
      option('brings_with_messages', '--pages-with-messages <BOOLEAN>', boolean, {
        description: 'Bring pages with each message.',
      }),
      option('suggests_claims', '--suggest-claims <BOOLEAN>', boolean, {
        description: 'Let each night suggest claims for Review.',
      }),
      option('days_between_nights', '--days-between-nights <DAYS>', choice(['1', '2', '7']), {
        description: 'How often the memory tidies its pages at night.',
      }),
      option('time_zone', '--time-zone <ZONE>', text, {
        description: 'The time zone of the User, for example Europe/Paris.',
      }),
      option('search_service', '--search-service <SERVICE>', choice(Object.keys(SEARCH_SERVICES)), {
        description: 'The service for search by meaning. It needs --search-key-file.',
      }),
      option('search_key_file', '--search-key-file <FILE>', readable_file, {
        description:
          'Read the key of that service from this file, or - for stdin. No record of commands keeps it.',
      }),
      option('remove_search_key', '--remove-search-key', boolean, {
        default: false,
        description: 'Remove the key. Search by meaning stops.',
      }),
      json_output(),
    ],
  );
  command(
    'memory try-again',
    for_the_boss('Try again what failed: the start, the lessons and the night.'),
    [
      option('only_lessons', '--only-lessons', boolean, {
        default: false,
        description: 'Try only the work that the memory could not read. No night starts.',
      }),
      json_output(),
    ],
  );
  command(
    'memory allow-removal',
    for_the_boss('Say yes to the first removal of weak ideas that waits.'),
    [json_output()],
  );
  command(
    'memory lessons-not-used',
    for_the_boss('Show the words of the User that the memory could not file.'),
    [json_output()],
  );
  command(
    'memory load',
    for_the_boss('Add a checked load of past work, take it back (undo), or finish it (retry).'),
    [
      argument('load', '<LOAD>', text),
      argument('action', '<ACTION>', choice(['add', 'undo', 'retry'])),
      json_output(),
    ],
  );
  command(
    'memory claims',
    'Show the claims of the night that wait, or answer them. Only the User and The Boss can answer.',
    [
      option('accept', '--accept <CLAIM_ID>', integer(1), {
        repeat: true,
        description: 'Accept this claim. Repeat for more.',
      }),
      option('reject', '--reject <CLAIM_ID>', integer(1), {
        repeat: true,
        description: 'Reject this claim. Repeat for more.',
      }),
      json_output(),
    ],
  );
  command(
    'memory sources',
    'Show the accounts and links that the memory reads, or change one. Only the User and The Boss can change them.',
    [
      change_input(
        'One change as JSON, from this file or - for stdin: {"account_id","learns":true}, {"account_id","channels":[ID]}, {"account_id","calendars":"all" or [ID]}, {"add_link":URL} or {"remove_link":ID}.',
      ),
      json_output(),
    ],
  );
  command(
    'memory source',
    for_the_boss('Show the channels, calendars or archive status of a source, or archive it.'),
    [
      argument('source', '<SOURCE>', text, {
        description: 'An account ID, link-LINK_ID, messages or contacts-mac.',
      }),
      argument(
        'action',
        '<ACTION>',
        choice(['channels', 'calendars', 'status', 'archive', 'restore']),
        {
          description:
            'channels, calendars, status, archive or restore. GBrain can delete an archive after 72 hours.',
        },
      ),
      json_output(),
    ],
  );
  command(
    'memory mac-source',
    for_the_boss('Choose the Mac that gives iMessage or Apple Contacts to the memory.'),
    [
      argument('source', '<SOURCE>', choice([...MAC_SOURCES])),
      option('machine_id', '--machine <MACHINE_ID>', text, { description: 'Read from this Mac.' }),
      option('off', '--off', boolean, {
        default: false,
        description: 'Stop reading. What the memory has stays.',
      }),
      option('allow', '--allow', boolean, {
        default: false,
        description: 'Open the place on the Mac where a person allows the access.',
      }),
      json_output(),
    ],
  );
  command(
    'memory voice',
    for_the_boss('Save the words of a voice note. All staff can read them.'),
    [
      ...text_input(),
      option('audio', '--audio <FILE>', readable_file, {
        description: 'Keep this recording too: a .webm, .m4a, .ogg or .wav file.',
      }),
      option('note_id', '--note-id <UUID>', uuid, {
        description: 'The ID of a note that you send again.',
      }),
      json_output(),
    ],
  );
  command(
    'memory chats',
    for_the_boss('Check the chats of a ChatGPT or Claude export, or import them with --save.'),
    [
      argument('file', '<FILE>', readable_file, {
        description: 'The conversations.json of the export. Unpack a ZIP first.',
      }),
      option('chats', '--chat <NUMBER>', integer(1), {
        repeat: true,
        description: 'Take only this chat, by its number in the check. Repeat for more.',
      }),
      option('save', '--save', boolean, {
        default: false,
        description: 'Import the chats. Without it, nothing is saved.',
      }),
      json_output(),
    ],
  );
  command(
    'memory working-text',
    for_the_boss('Show or change the text on how The Boss and Managers work with the User.'),
    [
      change_input(
        'One change as JSON, from this file or - for stdin: {"text","replaces":TEXT_NOW}, {"locked":true}, {"use":WAITING} with the waiting text as shown, or {"back_to":VERSION}.',
      ),
      json_output(),
    ],
  );
  command(
    'memory guidance',
    'Show what the memory learned for a Worker type, or lock it, use the waiting text or go back to a version. Only the User and The Boss can change it.',
    [
      argument('worker_type', '<WORKER_TYPE>', text),
      argument('action', '[ACTION]', choice(['lock', 'use', 'back'])),
      option('input_json', '--input-json <FILE>', readable_file, {
        description:
          'The change as JSON. lock: {"stage","locked":true}, with "question" for one question. use: {"read":{STAGE:WAITING}} with the waiting text as shown. back: {"stage","version"}. Default: stdin.',
      }),
      json_output(),
    ],
  );

  group(
    'review-page',
    'Make the final page of Review as HTML: the page that shows when no card is left.',
    'data',
  );
  command(
    'review-page guide',
    'Print how to make the page, and save a copy of the standard page as HTML to start from.',
    [
      option('out', '--out <DIR>', text, {
        description: 'Save review-page.html in this folder. Default: TMPDIR.',
      }),
      json_output(),
    ],
  );
  command(
    'review-page preview',
    'Draw a page that is not saved yet, from a JSON object {page}, at several window sizes.',
    [json_input(), out_folder(), json_output()],
  );
  command(
    'review-page save',
    'Replace the final page of Review from a JSON object {page}. A null page brings the standard page back. Only the User and The Boss can do this.',
    [json_input(), json_output()],
  );
  command('review-page show', 'Read the saved final page of Review.', [json_output()]);

  group('simulator', 'Manage disposable simulators for a Mac Ticket.', 'worker');
  command('simulator clone', 'Clone a simulator for this Ticket and print its new UDID.', [
    argument('source', '<SOURCE_UDID>', text),
    json_output(),
  ]);

  command('simulator handoff', 'Exclude this Ticket’s clone from cleanup for a Manager handoff.', [
    argument('udid', '<UDID>', text),
    json_output(),
  ]);

  group('preview', "Publish a Ticket's running application as a preview link.", 'supervisor');
  const preview_ticket = () =>
    option('ticket_id', '--ticket <TICKET_ID>', text, {
      required: true,
      description: 'The Ticket whose application this is.',
    });
  command('preview prepare', "Reserve a preview base path on the Ticket's machine.", [
    preview_ticket(),
    json_output(),
  ]);
  command('preview register', "Check the Ticket's loopback listener and return its link.", [
    preview_ticket(),
    option('port', '--port <INTEGER>', integer(1024, 65535), { required: true }),
    json_output(),
  ]);
  command('preview show', "Show the Ticket's current preview and its link.", [
    preview_ticket(),
    json_output(),
  ]);
  command('preview stop', "End the Ticket's preview and close its open requests.", [
    preview_ticket(),
    json_output(),
  ]);

  group('project', 'List, read, create, and change projects.', 'data');
  command('project create', 'Create one project.', [
    option('name', '--name <TEXT>', text, { description: 'Project display name.', required: true }),
    option('summary', '--summary <TEXT>', text, { description: 'Project summary text.' }),
    option('folder_path', '--folder-path <TEXT>', text, {
      description: 'Absolute project folder path.',
    }),
    option('repository_url', '--repository-url <TEXT>', text, {
      description: 'Git repository URL for Ticket checkouts.',
    }),
    option('default_branch', '--default-branch <TEXT>', text, {
      description: 'Default Git branch for Ticket checkouts.',
    }),
    json_output(),
  ]);
  command('project repositories', 'List the repositories of the connected GitHub accounts.', [
    option('search', '--search <TEXT>', text, { description: 'Only names with these words.' }),
    json_output(),
  ]);
  command('project list', 'List projects with their repositories.', [
    ...page_inputs(),
    json_output(),
  ]);
  command('project set', 'Change one project field.', [
    argument('project_id', '<PROJECT_ID>', text, {}),
    argument(
      'field',
      '<FIELD>',
      choice(['default-branch', 'folder-path', 'name', 'repository-url', 'summary']),
      {},
    ),
    ...text_input('value'),
    option('clear', '--clear', boolean, { default: false, description: 'Clear the field.' }),
    json_output(),
  ]);
  command('project show', 'Read one project or its summary.', [
    argument('project_id', '<PROJECT_ID>', text, {}),
    argument('part_names', '[PART_NAMES...]', text, {
      description: 'Parts to print: summary.',
    }),
    json_output(),
  ]);

  group(
    'project repository',
    "Change a project's repositories. The first one is its main one.",
    'data',
  );
  const project_repository = () => [
    argument('project_id', '<PROJECT_ID>', text, {}),
    argument('repository', '<REPOSITORY>', text, {
      description: 'Its name in `panels project show`.',
    }),
  ];
  const repository_use = () =>
    option('use', '--use <USE>', choice(['every-ticket', 'when-needed']), {
      description: 'Whether each new Ticket gets it, or only a Ticket that asks for it.',
    });
  const repository_branch = () =>
    option('default_branch', '--default-branch <TEXT>', text, {
      description: 'Default Git branch for Ticket checkouts.',
    });
  command('project repository add', 'Add a repository to a project.', [
    argument('project_id', '<PROJECT_ID>', text, {}),
    argument('repository_url', '<REPOSITORY_URL>', text, {}),
    repository_branch(),
    repository_use(),
    json_output(),
  ]);
  command('project repository set', 'Change the use or the branch of a repository.', [
    ...project_repository(),
    repository_branch(),
    repository_use(),
    json_output(),
  ]);
  command(
    'project repository remove',
    'Remove a repository from a project. A Ticket that has started keeps it.',
    [...project_repository(), json_output()],
  );

  group('file', 'Open files that Regular Staff serves.', 'everyone');
  command('file get', 'Copy a file that a Brief or a message names, and print its path.', [
    argument('link', '<LINK>', text),
    json_output(),
  ]);
  command('recap', 'Write a recap for the current Ticket, Manager, or The Boss.', text_input(), {
    audience: 'everyone',
  });
  command(
    'review',
    'Show what waits on the User, in the order of Review, and which cards are new or skipped.',
    [json_output()],
    {
      audience: 'supervisor',
    },
  );
  command(
    'move-review-cards',
    "Move cards in the User's Review to new or to skipped. Only The Boss can do this.",
    [
      argument('to', '<new|skipped>', choice(['new', 'skipped'])),
      option('ticket_ids', '--ticket <TICKET_ID>', text, {
        description: 'Move the card of this Ticket. Repeat for each Ticket.',
        repeat: true,
      }),
      option('manager_ids', '--manager <MANAGER_ID>', text, {
        description: 'Move the cards of this Manager. Repeat for each Manager.',
        repeat: true,
      }),
      option('chief', '--chief', boolean, {
        default: false,
        description: "Move The Boss's own cards.",
      }),
      json_output(),
    ],
    { audience: 'supervisor' },
  );
  command(
    'order-review-cards',
    "Put cards first in the User's Review, in the order that you name them. Only The Boss can do this.",
    [
      argument('cards', '[CARDS...]', text, {
        description:
          'Ticket IDs, Manager IDs or chief, as panels review --json shows them. New and skipped cards each go first in their own pile. The other cards keep their order.',
      }),
      option('oldest_first', '--oldest-first', boolean, {
        default: false,
        description: 'Remove every place, so that all cards are oldest first again.',
      }),
      json_output(),
    ],
    { audience: 'supervisor' },
  );

  command(
    'restart',
    'Ask the foreground Regular Staff supervisor to replace its application.',
    [],
    {
      audience: 'host',
    },
  );
  group('message', 'Preview a message or check its delivery.');
  command(
    'message preview',
    'Draw a local HTML page as a message in chat and Review on desktop and phone. No delivery or network access. Use --inline to preview the text of a message instead.',
    [
      argument('path', '<FILE>', readable_file, {}),
      option('inline', '--inline', boolean, {
        default: false,
        description: 'Read message text with inline HTML.',
      }),
      option('press', '--press <LABEL>', text, {
        repeat: true,
        description: 'Press a visible label or button in order. Repeat for each step.',
      }),
      option('fill', '--fill <NAME=VALUE>', text, {
        repeat: true,
        description: 'Fill a named field before pressing. Repeat for each field.',
      }),
      out_folder(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command(
    'message status',
    'Show delivery status for a message ID from send-message.',
    [argument('message_id', '<MESSAGE_ID>', text, {}), json_output()],
    { audience: 'everyone' },
  );
  command(
    'wait-for-checks',
    'Get a message when the GitHub checks of a pull request end, so that you can end your turn.',
    [argument('url', '<PULL_REQUEST_URL>', text), json_output()],
    { audience: 'everyone' },
  );
  command(
    'send-message',
    'Send one message to the User, The Boss, a Ticket, or a Manager. HTML in a message to the User runs in the chat, as in a proposal: a complete `<div>...</div>` that starts on its own line, or `![Name](/files/.../page.html)` alone on its line. The home keeps a copy with the local pictures. A form with `data-answers` sends what the User chose back as one message, once for each page. HTML in a code block stays code.',
    [
      option('owner', '--owner', boolean, { default: false, description: 'Send to the User.' }),
      option('chief', '--chief', boolean, {
        default: false,
        description: 'Send to The Boss.',
      }),
      option('ticket_id', '--ticket <TICKET_ID>', text, {
        description: "Send to a Ticket's Worker.",
      }),
      option('manager_id', '--manager <MANAGER_ID>', text, { description: 'Send to a Manager.' }),
      option('urgent', '--urgent', boolean, {
        default: false,
        description:
          'Only with --owner. Use it only when something breaks or is lost while it waits for the User.',
      }),
      option('mode', '--mode <CHOICE>', choice(['queue', 'steer', 'send_now']), {
        default: 'steer',
        description: 'Steer into the running turn, queue behind it, or interrupt it.',
      }),
      option('files', '--file <PATH>', text, {
        description:
          'Attach a file to the message. Repeat for each file. You see it in the message. An agent reads its path in the prompt.',
        repeat: true,
      }),
      ...text_input(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command(
    'iphone-code',
    'Make the code that connects the iPhone of the User, as a picture and a link for a message.',
    [out_folder()],
    { audience: 'everyone' },
  );
  command('serve', 'Start the Regular Staff web server and its background work.', [], {
    audience: 'host',
  });

  const skill_change_help =
    "The User can edit skills directly. The Boss must first get the User's explicit approval in chat for the exact change. If the proposal changes, The Boss must ask again. The User can give The Boss a lasting permission to change skills without this approval. The server checks roles and does not check consent. Workers and Managers can propose changes but cannot edit skills.";
  const worker_type_save_help =
    "A save also writes the skill of the Worker type. The Boss and Managers must first get the User's explicit approval in chat for the exact change. If the change is different after that, ask again. The one exception is a message from the Proposal part of a Worker type page: The Boss answers it with structure answer. The server does not check consent. Only the User and The Boss can delete a Worker type.";
  const skill_change_command = (
    path: string,
    summary: string,
    inputs: Parameters<CliCommand['addInputs']>[0],
  ) => command(path, summary + ' ' + skill_change_help, inputs).summary(summary);

  group('skill', skill_change_help, 'config').summary('Read and edit the managed skills.');
  skill_change_command('skill apply', 'Apply a reviewed skill manifest in one step.', [
    json_input(),
    json_output(),
  ]);
  command(
    'skill check',
    'Report every skill that names a command, Stage, or skill this build lacks.',
    [json_output()],
  );
  skill_change_command(
    'skill delete',
    'Delete a skill and its folder, unless a Worker type uses it.',
    [argument('name', '<NAME>', text, {}), json_output()],
  );
  skill_change_command('skill edit', "Change a skill's description or its Markdown body.", [
    argument('name', '<NAME>', text, {}),
    option('description', '--description <TEXT>', text, {
      description: 'The one-line description in the frontmatter.',
    }),
    ...text_input(),
    json_output(),
  ]);
  command('skill list', 'List the managed skill names.', [json_output()]);
  command('skill show', 'Print the Markdown body of a skill.', [
    argument('name', '<NAME>', text, {}),
    json_output(),
  ]);
  skill_change_command('skill write-file', "Write a supporting file inside a skill's folder.", [
    argument('name', '<NAME>', text, {}),
    argument('path', '<PATH>', text, {}),
    ...text_input(),
    json_output(),
  ]);

  group('stalls', 'Alarm on stalled Regular Staff work.', 'host');
  command('stalls watchdog', 'Alarm once on each open stall and on a stale checker heartbeat.', [
    option('db_path', '--db <FILE>', readable_path('file', true), { required: true }),
    option('state_dir', '--state-dir <DIRECTORY>', readable_path('directory', false), {
      required: true,
    }),
  ]);

  group('ticket', 'Read, decide, create, and steer Tickets.', 'supervisor');
  command('ticket approve', 'Approve a proposal and keep the plan unless a shortcut is given.', [
    TICKET_ID(),
    option('ceiling', '--ceiling <STAGE>', text, {
      description: `Skip reviews up to this stage. Later choices stay. Use done for ${NO_FURTHER_REVIEW}.`,
    }),
    option('holder', '--holder <HOLDER>', text, {
      description:
        'Choose a Reviewer. Use owner for User, chief for The Boss, the assigned Manager id, or BACKEND/MODEL/REASONING for an agent. Default: the Reviewer that the plan names for the --ceiling stage, or else the present one.',
    }),
    option('note', '--note <TEXT>', text, {
      description: 'Include instructions for the Worker in the approval.',
    }),
    option('kickoff_title', '--kickoff-title <TEXT>', text, {
      description: 'Retitle the Ticket while approving its brief.',
    }),
    option('proposal_id', '--proposal-id <INTEGER>', integer(1), {
      description: 'The proposal you read. Default: the proposal parked now.',
    }),
    json_output(),
  ]);
  command('ticket assign', 'Move a Ticket to a Manager or to The Boss.', [
    TICKET_ID(),
    option('chief', '--chief', boolean, { default: false, description: 'Assign to The Boss.' }),
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: 'Assign to this active Manager.',
    }),
    json_output(),
  ]);
  command('ticket backlog', 'Defer automatic Worker steps and keep the work.', [
    TICKET_ID(),
    json_output(),
  ]);
  command('ticket block', 'Make a Ticket wait for another Ticket.', [
    TICKET_ID(),
    option('blocker_id', '--by <TICKET_ID>', text, {
      description: 'The Ticket it waits for.',
      required: true,
    }),
    json_output(),
  ]);
  command(
    'ticket create',
    'Create one Ticket from JSON. Workers must supply a Brief and name its reviewer.',
    [
      json_input(),
      option('machine_id', '--machine-id <MACHINE_ID>', text, {
        description: 'Destination from panels machine list. Default: the home.',
      }),
      json_output(),
    ],
  );
  command('ticket delete', 'Delete one Ticket permanently. Its running work is stopped.', [
    TICKET_ID(),
    json_output(),
  ]);
  command(
    'ticket edit',
    'Change Ticket fields, or add and remove stages ahead, from a JSON object. Keys: panels ticket schema edit.',
    [
      argument('ticket_id', '[TICKET_ID]', text, { description: 'Default: your own Ticket.' }),
      json_input(),
      json_output(),
    ],
  );
  command(
    'ticket history',
    "Read the messages in a Ticket's Worker conversation.",
    [
      argument('ticket_id', '[TICKET_ID]', text, {
        envNames: ['PLAN_TICKET_ID'],
        description: 'Default: your own Ticket.',
      }),
      option('previous', '--previous', boolean, {
        default: false,
        description: 'Read the Worker conversation before the current one.',
      }),
      limit_input(100),
      option('before', '--before <INTEGER>', integer(), {
        description: 'Read the page before this sequence.',
      }),
      option('after', '--after <INTEGER>', integer(), {
        description: 'Read forward from this sequence.',
      }),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command(
    'ticket list',
    'List live Tickets and what each needs. ' + TICKET_FIELDS,
    [
      option('machine_id', '--machine-id <ID>', text, {
        description: 'Only Tickets assigned to this machine.',
      }),
      option('unblocked', '--unblocked', boolean, {
        description: 'Only Tickets with blocked=false, regardless of needs.',
      }),
      option('manager', '--manager <MANAGER_ID>', text, {
        description: "Only this Manager's Tickets.",
      }),
      option('chief', '--chief', boolean, {
        default: false,
        description: "Only The Boss's own Tickets.",
      }),
      option('needs', '--needs <NEED>', choice([...TICKET_NEEDS]), {
        description: `Only Tickets with this need. Repeat for more: ${TICKET_NEEDS.join(', ')}.`,
        repeat: true,
      }),
      option('backlog', '--backlog', boolean, {
        default: false,
        description: 'Show backlogged Tickets instead.',
      }),
      option('done', '--done', boolean, {
        default: false,
        description: 'Show done Tickets instead.',
      }),
      option('all', '--all', boolean, {
        default: false,
        description: 'Show live, backlogged, and done Tickets.',
      }),
      option('worker_type', '--worker-type <TEXT>', text, {
        description: 'Only this Worker type. Repeat for more.',
        repeat: true,
      }),
      option('stage', '--stage <STAGE>', text, {
        description: 'Only this Stage. Repeat for more.',
        repeat: true,
      }),
      option('exclude_stage', '--exclude-stage <STAGE>', text, {
        description: 'Leave out this Stage. Repeat for more.',
        repeat: true,
      }),
      option('search', '--search <TEXT>', text, { description: 'Case-insensitive text search.' }),
      option('project', '--project <TEXT>', text, { description: 'Only this project name.' }),
      option('project_id', '--project-id <TEXT>', text, { description: 'Only this project id.' }),
      ...page_inputs(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command(
    'ticket propose',
    'File the proposal for the current Stage of your own Ticket. Prints the Stage it was filed at. HTML in the text shows live, and so does a file, as ![Name](artifacts/page.html), if the Stage takes them. Send a text of more than 100 KB on stdin, not with --message.',
    text_input().concat([
      option('stage', '--stage <STAGE>', text, {
        description:
          'Refuse to file unless the Ticket is at this Stage. Give the Stage or its field, for example needs_implementation or implementation.',
      }),
      option('read_note', '--read-note <NUMBER>', integer(1), {
        description:
          'Say that you read the note of the last decision, by the number of its proposal. Needed only for a note that came during your turn.',
      }),
      option('card', '--card <FILE>', readable_file, {
        description:
          'Design the card of this proposal, on a Stage that lets its Worker do so. The JSON file holds "structure" and "design". See panels structure schema --for proposal.',
      }),
      json_output(),
    ]),
    { audience: 'worker' },
  );
  command(
    'ticket recheck-worker-cleanup',
    'Recheck Worker cleanup without starting work or discarding evidence.',
    [TICKET_ID(), json_output()],
  );
  command(
    'ticket preview',
    'Draw the card of a proposal with parts, on web and on a phone, as two images.',
    [
      TICKET_ID(),
      argument('field', '[RESULT]', text, {
        description: 'The result to draw. Default: the proposal that waits, or the last result.',
      }),
      out_folder(),
      json_output(),
    ],
  );
  command('ticket request-recap', 'Ask a Ticket below you for a fresh recap.', [
    TICKET_ID(),
    json_output(),
  ]);
  command(
    'ticket restart-worker',
    'Restart the Worker of a Ticket, optionally on another model or account.',
    [
      TICKET_ID(),
      option('backend', '--backend <BACKEND>', text, { description: 'Backend to restart on.' }),
      option('model', '--model <MODEL>', text, { description: 'Model on that backend.' }),
      option('reasoning_effort', '--reasoning-effort <TEXT>', text, {
        description: 'Reasoning effort, for a model that takes one.',
      }),
      option('account', '--account <NAME>', text, {
        description:
          'Account of the backend, by name (panels account list). Default: the saved one, or the first one on a cloud computer.',
      }),
      json_output(),
    ],
  );
  command('ticket rerun', 'Rerun the command of a Ticket at a command stage.', [
    argument('ticket_id', '[TICKET_ID]', text, {
      envNames: ['PLAN_TICKET_ID'],
      description: 'Default: your own Ticket.',
    }),
    json_output(),
  ]);
  group('ticket repository', 'The repositories of a Ticket.', 'everyone');
  command(
    'ticket repository add',
    'Add a repository of the project to a Ticket, and wait until its checkout is there.',
    [
      argument('name', '<NAME>', text, { description: 'Its name in `panels project show`.' }),
      option('ticket_id', '--ticket <TICKET_ID>', text, {
        envNames: ['PLAN_TICKET_ID'],
        description: 'Default: your own Ticket.',
      }),
      json_output(),
    ],
  );
  command(
    'ticket repository remove',
    'Take a repository from a Ticket, for example one that its machine cannot clone. The files of a checkout stay.',
    [
      argument('name', '<NAME>', text, { description: 'Its name in the Ticket.' }),
      option('ticket_id', '--ticket <TICKET_ID>', text, {
        required: true,
      }),
      json_output(),
    ],
  );
  command(
    'ticket move-review',
    'Give the review that waits to someone else. An agent that reviews can add a note for them.',
    [
      TICKET_ID(),
      option('to', '--to <REVIEWER>', text, {
        required: true,
        description:
          'Use owner for User, chief for The Boss, the assigned Manager id, or BACKEND/MODEL/REASONING for an agent.',
      }),
      ...text_input(),
      json_output(),
    ],
  );
  command('ticket resume', 'Resume automatic Worker steps under the existing gates.', [
    TICKET_ID(),
    json_output(),
  ]);
  command('ticket schema', 'Show the keys that ticket create and ticket edit accept.', [
    argument('operation', '[OPERATION]', choice(['create', 'edit']), {
      description: 'create or edit. Default: both.',
    }),
    json_output(),
  ]);
  command('ticket send-back', 'Send the pending proposal of a Ticket back with guidance.', [
    TICKET_ID(),
    ...text_input(),
    option('proposal_id', '--proposal-id <INTEGER>', integer(1), {
      description: 'The proposal you read. Default: the proposal parked now.',
    }),
    json_output(),
  ]);
  command(
    'ticket show',
    'Read a Ticket, or your own, as a header and its parts. ' + TICKET_FIELDS,
    [
      argument('ticket_id', '[TICKET_ID]', text, {
        description: 'A Ticket id (t_...). Default: your own Ticket.',
      }),
      argument('part_names', '[PART_NAMES...]', text, {
        description:
          'Parts to print. Separate them by spaces or commas. If a result has parts, RESULT.PART prints one of them, and RESULT.design.html prints the HTML that draws its card.',
      }),
      option('decision', '--decision', boolean, {
        description: 'Read the last decision, its full note, and whether the note arrived.',
      }),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command('ticket unblock', 'Stop a Ticket waiting for another Ticket.', [
    TICKET_ID(),
    option('blocker_id', '--by <TICKET_ID>', text, {
      description: 'The Ticket it waits for.',
      required: true,
    }),
    json_output(),
  ]);

  group(
    'structure',
    'Say which parts the proposal of a Stage has, and how its card looks.',
    'data',
  );
  command('structure schema', 'Show how to write a structure and a design.', [
    option('for', '--for <WHAT>', choice(['stage', 'proposal']), {
      description:
        'stage: one look for each proposal of a Stage. proposal: the look of the one that you file now.',
      default: 'stage',
    }),
    json_output(),
  ]);
  command(
    'structure preview',
    'Check a structure file, draw its card on web and phone, count phone screens, and show the text for the agent.',
    [
      option('input_json', '--input-json <FILE>', readable_file, {
        description:
          'Read the structure and the design from this file, or - for stdin. Without it, --content shows in the standard look.',
      }),
      option('content', '--content <FILE>', readable_file, {
        description:
          'Fill the card with this proposal text. Its files count from its folder, and artifacts/ is the one of your Ticket. Default: sample content.',
      }),
      out_folder(),
      json_output(),
    ],
  );
  command(
    'structure save',
    'Put a structure file on one Stage of a saved Worker type. ' + worker_type_save_help,
    [
      option('worker_type', '--worker-type <TEXT>', text, {
        description: 'The Worker type.',
        required: true,
      }),
      option('stage', '--stage <STAGE>', text, {
        description: 'The Stage or its result, for example needs_implementation.',
        required: true,
      }),
      json_input(),
      json_output(),
    ],
  ).summary('Put a structure file on one Stage of a saved Worker type.');
  const message_id = () =>
    argument('message_id', '<MESSAGE_ID>', text, {
      description: 'The ID in the last line of the message.',
    });
  command(
    'structure show',
    'Write the parts and the card that a message from a Worker type page is about to files.',
    [
      message_id(),
      option('out', '--out <DIR>', text, {
        description: 'Write shape.json, and card.html for a card with its own design, here.',
        required: true,
      }),
      json_output(),
    ],
  );
  command(
    'structure answer',
    'Answer a message from the Proposal part of a Worker type page. With a structure file, save it on that Stage together with the answer. Without one, only answer, for example with a question. Each message takes one answer. Only The Boss can do this.',
    [
      message_id(),
      option('input_json', '--input-json <FILE>', readable_file, {
        description: 'The changed shape.json of structure show.',
      }),
      ...text_input(),
      json_output(),
    ],
  ).summary('Answer a message from the Proposal part of a Worker type page.');

  group('worker-type', worker_type_save_help, 'config').summary(
    'Read and declare the Worker types.',
  );
  command('worker-type delete', 'Remove a Worker type. Its Tickets keep their stages and skill.', [
    argument('worker_type', '<WORKER_TYPE>', text, {}),
    json_output(),
  ]);
  command('worker-type list', 'List the Worker types.', [json_output()]);
  const save_worker_type =
    'Save a Worker type from JSON and generate its specialist skill. Put the Brief stage and its result first. To edit a saved type, first run worker-type show NAME without --out, and put that whole output in your JSON as the object edited_from. Do this also for a copy from --out, before you change it. The save is refused if somebody changed the type after that.';
  command(
    'worker-type save',
    `${save_worker_type} A design can name an HTML file beside the JSON file: {"html": "@card.html"}. To change only the structure and the design of one Stage, use structure save. ${worker_type_save_help}`,
    [json_input(), json_output()],
  ).summary(save_worker_type);
  command(
    'worker-type show',
    'Print a Worker type. To edit it, keep this output, without --out, for the key edited_from of worker-type save.',
    [
      argument('worker_type', '<WORKER_TYPE>', text, {}),
      option('out', '--out <DIR>', text, {
        description:
          'Write the record and the HTML of its designs as files in this folder. worker-type save takes that record, also in another Regular Staff.',
      }),
      json_output(),
    ],
  );
  skill_change_command(
    'worker-type skill',
    "Change the description or Markdown body of a Worker type's skill.",
    [
      argument('worker_type', '<WORKER_TYPE>', text, {}),
      option('description', '--description <TEXT>', text, {
        description: 'The one-line description in the frontmatter.',
      }),
      ...text_input(),
      json_output(),
    ],
  );
  return root;
}
