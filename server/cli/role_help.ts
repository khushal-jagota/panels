import { CHIEF_LABEL } from '../shared/identity.ts';
import { find_command, type CliCommand } from './declarations.ts';

type Card = readonly (readonly [job: string, paths: readonly string[]])[];
const SUBAGENTS: Card[number] = [
  'Sub-agents',
  ['subagent start', 'subagent message', 'subagent stop', 'subagent list'],
];
const WORKER_CARD: Card = [
  [
    'Your Ticket',
    [
      'ticket show',
      'ticket propose',
      'ticket rerun',
      'ticket repository add',
      'conversation search',
      'recap',
    ],
  ],
  ['Create a Ticket', ['ticket schema', 'ticket create']],
  [
    'Talk',
    [
      'send-message',
      'message preview',
      'message status',
      'file get',
      'wait-for-checks',
      'iphone-code',
    ],
  ],
  SUBAGENTS,
  [
    'Look around',
    ['agent list', 'account list', 'ticket list', 'ticket history', 'manager list', 'manager show'],
  ],
];
const READS: Card[number] = [
  'What needs whom',
  [
    'review',
    'agent list',
    'account list',
    'ticket list',
    'ticket show',
    'ticket preview',
    'ticket history',
    'conversation search',
    'manager list',
    'manager show',
  ],
];
const DECIDE: Card[number] = [
  'Decide',
  ['ticket approve', 'ticket send-back', 'ticket move-review'],
];
const REVIEWER_CARD: Card = [
  DECIDE,
  ['Read', ['ticket show', 'ticket history', 'ticket preview', 'file get']],
  ['Look around', ['ticket list', 'manager list', 'manager show']],
];
const STRUCTURES: Card[number] = [
  'Proposals with parts',
  ['structure schema', 'structure preview', 'structure save', 'structure show', 'structure answer'],
];
const STEER = [
  'ticket schema',
  'ticket create',
  'ticket assign',
  'machine move-work',
  'machine follow-move',
  'ticket edit',
  'ticket block',
  'ticket unblock',
  'ticket backlog',
  'ticket resume',
  'ticket delete',
  'ticket restart-worker',
  'ticket rerun',
  'ticket repository add',
  'ticket repository remove',
  'ticket request-recap',
];
const MANAGER_CARD: Card = [
  ['Diagnostics', ['conversation cancellations']],
  READS,
  DECIDE,
  ['Create and steer', STEER],
  STRUCTURES,
  ['Your own record', ['recap', 'manager set', 'page show', 'page edit', 'manager artifact write']],
  ['Prepare a Manager for others to hire', ['manager ready guide', 'manager ready draft']],
  [
    'Talk',
    [
      'send-message',
      'message preview',
      'message status',
      'file get',
      'wait-for-checks',
      'iphone-code',
    ],
  ],
  SUBAGENTS,
];
const CHIEF_CARD: Card = [
  READS,
  ['Diagnostics', ['conversation cancellations']],
  DECIDE,
  ["Sort the User's Review", ['move-review-cards', 'order-review-cards']],
  ['The memory', ['memory on', 'memory off', 'memory choices']],
  [
    'Create and steer',
    [
      ...STEER,
      'manager create',
      'manager configure',
      'manager order',
      'manager set',
      'manager request-recap',
      'manager reset',
      'chief reset',
      'manager settle',
      'manager archive',
      'manager restore',
      'manager delete',
    ],
  ],
  [
    'Do what the User does',
    [
      'schedule list',
      'account add',
      'agent-program list',
      'agent-program sign-in',
      'service connect',
      'machine remove',
      'personal-skill list',
      'manager ready publish',
      'worker-type configure',
      'chief changes',
    ],
  ],
  STRUCTURES,
  ['Your own record', ['recap', 'page show', 'page edit', 'review-page guide']],
  [
    'Publish a Ticket preview',
    ['preview prepare', 'preview register', 'preview show', 'preview stop'],
  ],
  [
    'Talk',
    [
      'send-message',
      'message preview',
      'message status',
      'file get',
      'wait-for-checks',
      'iphone-code',
    ],
  ],
  SUBAGENTS,
];
export const ROLE_CARDS: Record<'worker' | 'reviewer' | 'manager' | 'chief', Card> = {
  worker: WORKER_CARD,
  reviewer: REVIEWER_CARD,
  manager: MANAGER_CARD,
  chief: CHIEF_CARD,
};
const CALLERS: Record<keyof typeof ROLE_CARDS, string> = {
  worker: 'a Worker',
  reviewer: 'an agent that reviews',
  manager: 'a Manager',
  chief: CHIEF_LABEL,
};
export function role_of(environment: NodeJS.ProcessEnv): keyof typeof ROLE_CARDS | null {
  const actor = environment.REGULAR_STAFF_ACTOR?.trim();
  return actor && Object.hasOwn(ROLE_CARDS, actor) ? (actor as keyof typeof ROLE_CARDS) : null;
}
/** The other groups an agent may use: not hidden, not only host commands, not all on the card. */
function other_groups(root: CliCommand, card: Card, role: keyof typeof ROLE_CARDS): string[] {
  const on_card = new Set(card.flatMap(([, paths]) => paths));
  const leaves = (command: CliCommand): CliCommand[] =>
    command.commands.length
      ? command.commands.flatMap((child) => leaves(child as CliCommand))
      : [command];
  return root.commands
    .filter((child) => !(child as CliCommand & { _hidden?: boolean })._hidden)
    .filter((child) =>
      leaves(child as CliCommand).some(
        (leaf) =>
          leaf.audience !== 'host' &&
          (leaf.audience !== 'chief' || role === 'chief') &&
          !on_card.has(leaf.path.join(' ')),
      ),
    )
    .filter((child) => child.commands.length)
    .map((child) => child.name());
}
export function role_card(root: CliCommand, role: keyof typeof ROLE_CARDS): string {
  const card = ROLE_CARDS[role];
  const rows = card.flatMap(([, paths]) => paths).map((path) => `staff ${path}`);
  const width = Math.max(...rows.map((row) => row.length)) + 2;
  const lines = [`Regular Staff commands for ${CALLERS[role]}.`];
  for (const [job, paths] of card) {
    lines.push('', `${job}:`);
    for (const path of paths) {
      const command = find_command(root, path.split(' '));
      if (!command) throw new Error(`role help names a missing command: ${path}`);
      lines.push(`  ${`staff ${path}`.padEnd(width)}${command.description()}`);
    }
  }
  lines.push(
    '',
    `Other groups: ${other_groups(root, card, role).join(', ')}. Run staff <group> --help for their commands.`,
  );
  return lines.join('\n') + '\n';
}
