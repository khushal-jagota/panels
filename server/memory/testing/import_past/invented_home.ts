/** A home with invented words in the form that the old records have. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootstrap_application } from '../../../environments/bootstrap.ts';
import { createDatabaseFromSeed, type Database } from '../../../core/database/index.ts';
import type { ApplicationSchemaSeed, TransactionSql } from '../../../core/database/contracts.ts';
import { seed_shipped_worker_types } from '../../../worker_types/shipped.ts';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import { seed_machine_lease } from '../../../machines/fixture.ts';
import { load_worker_runtime_definitions } from '../../../worker_types/configuration.ts';
import { add_invented_ticket, INVENTED_MANAGER } from '../../learning/testing/invented_work.ts';

const AUGUST = Date.UTC(2026, 7, 20, 10) / 1000;
const NOVEMBER = Date.UTC(2026, 10, 20, 10) / 1000;
export const PASTED_MAIL =
  'Dear customer, thank you for your interest in our premium seed collection. We always recommend a dark green page with large pictures. Kind regards, Marlene Vogt, Vogt Seeds';
export const LONG_PROPOSAL =
  'The help text for frost: Frost is a thin layer of ice that forms when the air near the ground gets very cold. Many gardeners do not know this. In this text we first explain the history of frost, then the kinds of frost, and at the end what you can do.';
export const INVENTED_KEY = `ghp_${'aB3'.repeat(12)}`;
type Event = readonly [kind: string, payload: Readonly<Record<string, unknown>>];

const text = (words: string) => ({ content: [{ piece: 'text', text: words }] });
const prompt = (sender_label: string, words: string): Event => [
  'prompt',
  { ...text(words), sender_label, mode: 'queue' },
];
const answer = (words: string): Event => ['agent_message', text(words)];
let steps = 0;
const step = (
  command: string,
  detail: string | null = null,
  tool_call_status = 'completed',
): Event[] => {
  const tool_call_id = `step_${++steps}`;
  return [
    [
      'tool_call_started',
      { tool_call_id, title: command, tool_kind: 'execute', detail: JSON.stringify({ command }) },
    ],
    ['tool_call_finished', { tool_call_id, tool_call_status, detail }],
  ];
};
function add_events(
  tx: TransactionSql,
  conversation_id: string,
  events: readonly Event[],
  from: number,
): void {
  for (const [index, [kind, payload]] of events.entries())
    tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
      conversation_id,
      index + 1,
      kind,
      JSON.stringify(payload),
      from + index * 60,
    ]);
}
function add_conversation(
  tx: TransactionSql,
  id: string,
  owner_id: string,
  events: readonly Event[],
  from: number,
): void {
  tx.run(
    `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
     VALUES(?,'claude','claude-opus-4-9','/','full',?)`,
    [id, from],
  );
  tx.run('INSERT INTO conversation_history_catalog VALUES(?,?,?,?)', [
    'manager',
    owner_id,
    id,
    from,
  ]);
  add_events(tx, id, events, from);
}
const revision = (stage: string, words: string) =>
  prompt(
    'Panels',
    `Continue.\n[Ticket revision feedback]\nRevision feedback from owner owner for stage ${stage}:\n${words}\n[/Ticket revision feedback]`,
  );

export interface InventedHome {
  readonly database: string;
  readonly files: string;
  readonly old_ticket: string;
  readonly new_ticket: string;
  readonly pasted_ticket: string;
}
export function make_invented_home(folder: string): InventedHome {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, 'old.db');
  const files = join(folder, 'old-files');
  const seed = JSON.parse(
    readFileSync(
      new URL('../../../core/database/application_schema.json', import.meta.url),
      'utf8',
    ),
  ) as ApplicationSchemaSeed;
  const database: Database = createDatabaseFromSeed(path, seed, (tx) => {
    bootstrap_application(tx, AUGUST, 'UTC');
    seed_machine_lease(tx, HOME_MACHINE_ID);
    seed_shipped_worker_types(tx);
  });
  database.read(load_worker_runtime_definitions);
  const add = (
    title: string,
    implementation: string,
    done_at: number,
    events: readonly Event[],
  ) => {
    const id = add_invented_ticket(database, {
      title,
      worker_type: 'coding',
      model: 'claude-opus-4-9',
      done_at,
      brief: 'Write the texts of the frost alerts in the garden app.',
      proposals: { implementation },
    });
    database.write((tx) => {
      const { conversation_id } = tx.get<{ conversation_id: string }>(
        'SELECT conversation_id FROM ticket_conversations WHERE ticket_id=?',
        [id],
      )!;
      const of_this_ticket = events.map(([kind, payload]): Event => [
        kind,
        kind === 'proposal_filed' ? { ...payload, ticket_id: id } : payload,
      ]);
      add_events(tx, conversation_id, of_this_ticket, done_at - 3000);
    });
    return id;
  };
  const old_ticket = add('Frost alert', 'The alert says: Frost tonight. Cover the beans.', AUGUST, [
    prompt('owner', 'Make the alert short. I read it in the garden, with gloves on.'),
    prompt('You', 'An agent wrote this through the command.'),
    ...step(
      `cat > $TMPDIR/p.md <<'EOF'\nThe alert says: A potential frost event may occur.\nEOF\npanels ticket propose --body-file $TMPDIR/p.md`,
    ),
    revision('needs_implementation', 'Too vague. Say what I must do, in five words.'),
    ...step(
      `panels ticket propose <<'EOF'\nThe alert says: Frost tonight. Cover the beans.\nEOF`,
      'proposed on t_invented at needs_implementation',
    ),
    prompt(
      'owner',
      'The user rejected your proposal and provided the following guidance: Nobody knows who said this.',
    ),
    prompt('owner', `Good. The key for the weather service is ${INVENTED_KEY}`),
  ]);
  const new_ticket = add(
    'Watering list',
    '[The list](/files/tickets/ID/artifacts/list.html) shows each bed.',
    NOVEMBER,
    [
      prompt('owner', 'After September a label alone does not count.'),
      [
        'prompt',
        {
          ...text('I like that each bed has its own row. Keep the rows big, for gloves.'),
          sender_label: 'owner',
          mode: 'queue',
          sender: { kind: 'owner', id: 'owner' },
          recipient: { kind: 'ticket', id: 't_invented' },
        },
      ],
      answer('The rows stay big.'),
    ],
  );
  const from_owner = (words: string): Event => [
    'prompt',
    {
      ...text(words),
      sender_label: 'owner',
      mode: 'queue',
      sender: { kind: 'owner', id: 'owner' },
      recipient: { kind: 'ticket', id: 't_invented' },
    },
  ];
  const pasted_ticket = add('Seed order', 'The page lists the seeds.', NOVEMBER + 86_400, [
    answer('What must the page for the seed order show?'),
    from_owner(
      `Show the price of each bag. I hate it when a shop hides the price until the end.\n\nThis is the mail that I got from the shop:\n\n${PASTED_MAIL}`,
    ),
  ]);
  add('Shed door', 'The door has a sensor.', NOVEMBER + 2 * 86_400, [
    answer('Shall I start with the sensor for the door?'),
    from_owner('Yes, start.'),
  ]);
  add('Bed names', 'Each list has the name of the plant.', NOVEMBER + 3 * 86_400, [
    answer(
      'How must every list in the app name a bed? 1. By its number. 2. By the plant that grows in it.',
    ),
    from_owner('The second one.'),
  ]);
  const to_owner = (words: string): Event => [
    'message_to_owner',
    {
      ...text(words),
      sender_label: 'Worker',
      sender: { kind: 'ticket', id: 't_invented' },
      recipient: { kind: 'owner', id: 'owner' },
    },
  ];
  // Each answer is for the question to the User, and not for the last line before it.
  add('Rain icon', 'The icon is a blue drop.', NOVEMBER + 4 * 86_400, [
    to_owner('Which icon must rain have on every page? 1. A gray cloud. 2. A blue drop.'),
    answer('While I wait, I write the tests.'),
    from_owner('The blue one, always.'),
  ]);
  add('Snow color', 'The snow days are white.', NOVEMBER + 5 * 86_400, [
    to_owner('Which color must a snow day have in each calendar? 1. White. 2. Light gray.'),
    [
      'message_to_agent',
      {
        ...text('I asked the User about the color.'),
        sender_label: 'Worker',
        sender: { kind: 'ticket', id: 't_invented' },
        recipient: { kind: 'manager', id: INVENTED_MANAGER.id },
      },
    ],
    [
      'prompt',
      {
        ...text('Good. Tell me when the tests are green.'),
        sender_label: 'Manager',
        mode: 'queue',
        sender: { kind: 'manager', id: INVENTED_MANAGER.id },
        recipient: { kind: 'ticket', id: 't_invented' },
      },
    ],
    from_owner('The first one, in each calendar.'),
  ]);
  add('Wind text', 'The text names the wind in words.', NOVEMBER + 6 * 86_400, [
    to_owner('How must each page show the wind? 1. In numbers. 2. In words.'),
    to_owner('The test of the wind page is green.'),
    from_owner('In words, never in numbers.'),
  ]);
  // The User reads the proposal and writes a message about it, but decides nothing.
  add('Frost help', 'The help says: Cover the plants at dusk.', NOVEMBER + 7 * 86_400, [
    to_owner('I begin with the help text for frost now.'),
    ...step(`panels ticket propose <<'EOF'\nNot filed.\nEOF`, 'The server refused it.', 'failed'),
    ...step(
      `panels ticket propose <<'EOF'\n${LONG_PROPOSAL}\nEOF`,
      'proposed on t_invented at needs_implementation',
    ),
    answer('The proposal is filed.'),
    from_owner('Too long.'),
  ]);
  // From here on Panels writes the event itself, while the step runs.
  const with_event = ([started, finished]: Event[]): Event[] => [
    started!,
    ['proposal_filed', { ticket_title: 'Invented', field_label: 'Implementation' }],
    finished!,
  ];
  add('Sun page', 'The sun is yellow.', NOVEMBER + 8 * 86_400, [
    ...with_event(step(`panels ticket propose <<'EOF'\nThe sun is yellow.\nEOF`)),
    ...step(`panels ticket propose <<'EOF'\nNot filed.\nEOF`),
    from_owner('Too bright. Every page must use soft colors.'),
  ]);
  add('Hail page', 'The hail is gray.', NOVEMBER + 9 * 86_400, [
    ...with_event(step('panels ticket propose --body-file somewhere/hail.md')),
    from_owner('Yes, that one.'),
  ]);
  database.write((tx) => {
    tx.run("UPDATE tickets SET field_values=replace(field_values,'/ID/',?) WHERE id=?", [
      `/${new_ticket}/`,
      new_ticket,
    ]);
    // The first saved review, so that older notes come from the steps.
    tx.run('INSERT INTO api_operations VALUES(?,?,?,?,?,?,?)', [
      new_ticket,
      'invented_first',
      'owner',
      'owner',
      JSON.stringify({
        decision: 'approve',
        field: 'implementation',
        message: 'The rows are right.',
      }),
      '{"outcome":"applied"}',
      NOVEMBER - 60,
    ]);
    add_conversation(
      tx,
      'c_garden_day',
      INVENTED_MANAGER.id,
      [
        answer('I can send three alerts for each cold night.'),
        prompt('owner', 'One alert a night is enough. More than that and I turn them off.'),
      ],
      AUGUST + 86_400,
    );
    add_conversation(
      tx,
      'c_deleted',
      'm_deleted',
      [prompt('owner', 'I deleted this Manager, so do not learn from this.')],
      AUGUST + 86_400,
    );
  });
  database.close();
  const artifacts = join(files, 'tickets', new_ticket, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(artifacts, 'list.html'), `<h1>Beds</h1><p>${INVENTED_KEY}</p>`);
  return { database: path, files, old_ticket, new_ticket, pasted_ticket };
}
