import { CLI_COMMAND } from './command_name.ts';
const PROPOSE = `Use: ${CLI_COMMAND} ticket propose < PROPOSAL_FILE`;
const APPROVE = `Use: ${CLI_COMMAND} ticket approve TICKET_ID --ceiling STAGE`;
const SEND_BACK = `Use: ${CLI_COMMAND} ticket send-back TICKET_ID < GUIDANCE_FILE`;
const WORKER = [
  `Use: ${CLI_COMMAND} ticket show [PART_NAMES]`,
  PROPOSE,
  `Use: ${CLI_COMMAND} recap < RECAP_FILE`,
];
const HELP = [
  `Use: ${CLI_COMMAND} send-message --owner|--chief|--manager MANAGER_ID < MESSAGE_FILE`,
];

export const REMOVED_COMMANDS: Record<string, readonly string[] | ((rest: string[]) => string[])> =
  {
    worker: WORKER,
    'worker my-ticket': [WORKER[0]],
    'worker propose': [PROPOSE],
    'worker recap': [WORKER[2]],
    'worker request-help': HELP,
    'ticket request-help': HELP,
    'ticket proposal': (rest) =>
      rest.includes('accept')
        ? [APPROVE]
        : rest.includes('revise')
          ? [SEND_BACK]
          : rest.includes('submit')
            ? [PROPOSE]
            : [APPROVE, SEND_BACK, PROPOSE],
    'manager workspace': [
      `Use: ${CLI_COMMAND} manager show MANAGER_ID`,
      `Use: ${CLI_COMMAND} ticket list --manager MANAGER_ID`,
    ],
    'manager add-ticket': [`Use: ${CLI_COMMAND} ticket assign TICKET_ID --manager MANAGER_ID`],
    'manager remove-ticket': [`Use: ${CLI_COMMAND} ticket assign TICKET_ID --chief`],
    'manager conversation send': [`Use: ${CLI_COMMAND} send-message --manager MANAGER_ID`],
    'manager conversation reset': ['Reset a Manager conversation in the browser.'],
    'manager conversation': [
      `Use: ${CLI_COMMAND} send-message --manager MANAGER_ID`,
      'Reset a Manager conversation in the browser.',
    ],
    'ticket complete': ['Ask the Worker to propose the value.', APPROVE],
    'ticket employee-configuration': [
      `Use: ${CLI_COMMAND} ticket restart-worker TICKET_ID --backend BACKEND --model MODEL`,
    ],
    'server-event-loop-tasks': [`No ${CLI_COMMAND} command replaces it.`],
  };

export const REMOVED_OPTIONS: Record<string, string> = {
  'ticket list --active': 'Live Tickets are the default.',
  'ticket list --include-terminal': 'Use --all or --done.',
  'ticket list --backlogged': 'Use --backlog.',
  'ticket list --not-backlogged': 'Live Tickets are the default.',
  'ticket list --ticket-status': 'Use --needs NEED.',
  'ticket list --exclude-ticket-status': 'Use --needs NEED.',
  'manager list --active': 'Active Managers are the default.',
  'ticket approve --expected-proposal-revision': 'Use --proposal-id.',
  'ticket send-back --expected-proposal-revision': 'Use --proposal-id.',
  'ticket show --send-back': 'Use --decision.',
};

export function removed_command(words: string[]): { path: string; lines: string[] } | null {
  for (let length = Math.min(words.length, 3); length > 0; length--) {
    const path = words.slice(0, length).join(' ');
    const entry = REMOVED_COMMANDS[path];
    if (entry === undefined) continue;
    return { path, lines: typeof entry === 'function' ? entry(words.slice(length)) : [...entry] };
  }
  return null;
}
