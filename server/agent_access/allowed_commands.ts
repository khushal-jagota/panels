/**
 * The `staff` commands that an agent that asks first runs without a question. They only talk to
 * the home, or write a new folder in the temporary folder. A rule matches the start of a command,
 * so a command with an option that writes elsewhere cannot be here. Every other command asks.
 */
export const ALLOWED_STAFF_COMMANDS: readonly string[] = [
  ...[
    'show',
    'list',
    'history',
    'schema',
    'create',
    'edit',
    'propose',
    'approve',
    'send-back',
    'move-review',
    'backlog',
    'resume',
    'assign',
    'block',
    'unblock',
    'rerun',
    'restart-worker',
    'request-recap',
  ].map((name) => `ticket ${name}`),
  'recap',
  'send-message',
  'message status',
  'wait-for-checks',
  'conversation search',
  'file get',
  'agent list',
  'account list',
  'review',
  ...['list', 'show', 'set', 'request-recap', 'artifact list', 'artifact read'].map(
    (name) => `manager ${name}`,
  ),
  'machine list',
  'machine models',
  'page show',
  'page schema',
  'page edit',
  'structure schema',
  'worker-type list',
  'skill list',
  'skill show',
  'starting-file list',
  'starting-file show',
  'project list',
  'project show',
  'project repositories',
  ...['list', 'show', 'read', 'schema', 'manual-state', 'manual-write'].map(
    (name) => `measure ${name}`,
  ),
  'dataset list',
  'dataset show',
  'dataset read',
  // A sub-agent asks first too.
  ...['start', 'message', 'stop', 'list'].map((name) => `subagent ${name}`),
  ...['guide', 'list', 'show', 'save', 'test', 'on', 'off', 'delete'].map(
    (name) => `watch ${name}`,
  ),
  ...[
    'schema',
    'runtime',
    'list',
    'show',
    'status',
    'runs',
    'run-show',
    'create',
    'submit-script',
    'set-schedule',
    'request-run',
  ].map((name) => `measure-source ${name}`),
  ...['list', 'tools', 'run', 'direct', 'file', 'request', 'result'].map(
    (name) => `service ${name}`,
  ),
  'credential list',
  'credential request',
  'schedule guide',
  'schedule test',
  'schedule list',
  'schedule show',
  'schedule stop',
  'memory commands',
  'memory use',
  'preview show',
  'preview stop',
];

/** For the instructions of an agent that asks first. */
export const asks_first_note = (staff = false) =>
  'A command that changes something outside your folder or uses the internet needs a yes first. ' +
  `Run a \`${staff ? 'staff' : 'panels'}\` command alone, without a pipe, a redirect, a heredoc or a variable. Only then does it reach Regular Staff without a question. ` +
  'Write a long text to a file in your folder, then give that file to the command.';
