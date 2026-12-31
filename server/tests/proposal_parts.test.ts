import { mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { routes as file_routes } from '../files/routes.ts';
import { OWNER, type Principal } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import * as data from '../tickets/data/index.ts';
import {
  filed_card,
  filed_texts_for_agents,
  has_current_filed_text,
} from '../tickets/data/filed_texts.ts';
import type { ProposalStructure } from '../tickets/logic/proposal_parts/contracts.ts';
import { filed_values, read_filing } from '../tickets/logic/proposal_parts/filing.ts';
import { parts_not_drawn } from '../tickets/logic/proposal_parts/settings.ts';
import {
  remove_unnamed_proposal_files,
  sent_files,
  stored_proposal_files,
} from '../tickets/proposal_files.ts';
import { copy_sent_back_files } from '../tickets/sent_back_copies.ts';
import { ticket_detail, ticket_json } from '../tickets/views.ts';
import { field_revision, workspace_field, workspace_ticket } from '../tickets/workspace/views.ts';
import { read_stage_example } from '../proposal_editor/example.ts';
import { keep_stage_designs, remove_unused_stage_designs } from '../worker_types/stage_designs.ts';
import {
  one_text_keeps_its_own_sealed_copies_and_the_iphone_gets_a_link,
  a_long_text_is_read_in_one_pass,
  html_is_found_and_sentences_code_and_markdown_stay_text,
  the_files_that_a_page_names_go_into_the_page,
} from './shown_content.ts';
import { create, edit, fixture, fixture_path, now, read, worker } from './ticket_fixture.ts';

const structure: ProposalStructure = [
  { id: 'idea', kind: 'text', label: 'The idea', guidance: 'What changes.', max_characters: 20 },
  { id: 'screens', kind: 'images', label: 'Screens', guidance: 'In order.', min: 1 },
  { id: 'demo', kind: 'html', label: 'Try it', guidance: 'One interaction.' },
  { id: 'question', kind: 'text', label: 'Question', guidance: 'Only if needed.', optional: true },
  { id: 'cost', kind: 'number', label: 'Cost', guidance: 'Per year.', optional: true },
];
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

// Risk: a refused proposal keeps half of its parts, a Send back loses the parts that the Worker does
// not send again, or a link to a file opens another Ticket's bytes. Gap: no other proposal has files,
// or a text beside the one on the Ticket. The real upload service, writer and file route run here.
test('a proposal in parts keeps its content and its own files, and later filings change only what they name', async () => {
  content_that_looks_like_a_heading_stays_content();
  html_is_found_and_sentences_code_and_markdown_stay_text();
  a_long_text_is_read_in_one_pass();
  await the_files_that_a_page_names_go_into_the_page();
  const database = fixture();
  const db_path = fixture_path(database);
  const uploads = new AttachmentUploadService(database, db_path, { now: () => now });
  const structured = (parts = structure) => {
    const { id, workflow, stage } = create(database);
    const stages = workflow.stages.map((s) =>
      s.id === stage ? { ...s, structure: parts, design: {} } : s,
    );
    database.write((tx) =>
      tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [
        JSON.stringify({ ...workflow, stages }),
        id,
      ]),
    );
    return id;
  };
  const id = structured();
  const other = structured();
  const { workflow, stage } = read(database, id);
  let field = workflow.stages.find((s) => s.id === stage)!.gating_field!;
  const upload = async (ticket: string) => {
    const { upload_id } = uploads.reserve(worker(ticket), {
      destination: { kind: 'ticket', id: ticket, expected_conversation_id: null },
      filename: 'a.png',
      byte_count: PNG.length,
    });
    await uploads.transfer(upload_id, Readable.from([PNG]));
    return upload_id;
  };
  const write_artifact = (ticket: string, name: string) => {
    const folder = join(dirname(db_path), 'files', 'tickets', ticket, 'artifacts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), PNG);
  };
  const file = (body: string, files: Record<string, string | null> = {}, ticket = id) =>
    database.write((tx) =>
      apply(tx, 'propose', ticket, {
        body,
        principal: worker(ticket),
        now,
        files: sent_files(tx, () => uploads, ticket, files),
      }),
    );
  // Older saved stages can use IDs that new types refuse. Read both the filed and the omitted part.
  const legacy = structured([
    { id: '__proto__', label: 'Route', kind: 'text', guidance: 'Name a place.' },
    { id: 'constructor', label: 'Days', kind: 'number', guidance: 'Count days.', optional: true },
  ]);
  // A Text part takes words, also when a card has other parts.
  const words = '![Map](artifacts/map.png) <button>Go</button> [plan](artifacts/plan.html)';
  expect(() => file(`=== __proto__\n${words}`, {}, legacy)).toThrow('map.png');
  file('=== __proto__\nOslo', {}, legacy);
  const old = read(database, legacy);
  expect(old.pending_proposal!.body).toContain('Oslo');
  const legacy_values = database.read((sql) => filed_card(sql, old, field))!.card.values;
  expect(legacy_values['__proto__']).toBe('Oslo');
  expect(legacy_values['constructor']).toBeUndefined();
  const refusal = (...args: Parameters<typeof file>) => {
    try {
      file(...args);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('expected a refusal');
  };
  // Risk: Text only takes a page that nobody expects there, or asks for a heading.
  const text_only = structured([{ id: 'text', kind: 'text', label: 'Text', guidance: '' }]);
  const refused_text = refusal(
    'See:\n\n- ![Map](artifacts/map.png)\n- ![Film](f.mp4)\n\n<button>Go</button>\n\n```panels-chart\n{}\n```',
    {},
    text_only,
  );
  expect(refusal('```regular-staff-chart\n{}\n```', {}, text_only)).toContain('a chart');
  for (const named of ['a picture: ![Map]', 'a film: ![Film]', 'HTML: <button>Go', 'a chart'])
    expect(refused_text).toContain(named);
  file('One [plan](artifacts/plan.html).\n\n`<button>`\n=== a line', {}, text_only);
  expect(read(database, text_only).pending_proposal!.body).toBe(
    `One [plan](/files/tickets/${text_only}/artifacts/plan.html).\n\n\`<button>\`\n=== a line`,
  );
  const shown = () =>
    database.read(
      (sql) => filed_texts_for_agents(sql, data.read_ticket(sql, id)).filed_texts?.[field],
    );
  const kept = () => [...database.read(stored_proposal_files)];

  const image = { 'artifacts/a.png': await upload(id) };
  const whole =
    '=== idea\nOne day at a time.\n=== screens\n![Today](artifacts/a.png)\n=== demo\n<p>Hi</p>';
  // One refusal names every problem, and nothing is kept.
  const refused = refusal(whole.replace('at a time', 'x'.repeat(30)).replace('<p>Hi</p>', 'Hi'));
  expect(refused).toContain('3 parts need a change');
  for (const problem of ['The limit is 20', 'artifacts/a.png was not found', 'no HTML found'])
    expect(refused).toContain(problem);
  expect([shown(), kept(), read(database, id).pending_proposal]).toEqual([undefined, [], null]);

  file(whole, image);
  const plain = read(database, id).pending_proposal!.body;
  const [stored] = kept();
  const picture = `/files/tickets/${id}/filed/${stored}/a.png`;
  expect(plain).toContain(`### Screens\n\n![Today](${picture})`);
  const { html, text } = shown()!;
  expect(text).toContain(picture);
  // The app of the User draws the card. An agent reads the filed text and not the look.
  const pending = (reader: Principal) =>
    database.read((sql) => ticket_detail(sql, id, now, reader)).pending_proposal;
  expect(pending(OWNER)).toMatchObject({
    body: plain,
    card: { structure, values: { screens: [{ caption: 'Today', address: picture }] } },
  });
  expect(pending(worker(id))).not.toHaveProperty('card');

  const { proposal_id } = read(database, id);
  const back = { decision: 'send_back', field, proposal_id } as const;
  database.write((tx) =>
    apply(tx, 'decide', id, 'back', back, { kind: 'owner', id: 'owner' }, now),
  );
  await copy_sent_back_files(
    database,
    db_path,
    uploads,
    id,
    () => now,
    async (save) => save(),
  );
  const sent_back = field;
  field += '_2';
  expect(database.read((sql) => has_current_filed_text(sql, data.read_ticket(sql, id)))).toBe(true);
  const [next_stored] = kept().filter((name) => name !== stored);
  const next_picture = picture.replace(stored!, next_stored!);
  // A file that the Worker names again must come again. A link names the copy that Regular Staff keeps.
  const again = '=== screens\n![Today](artifacts/a.png)\n=== demo\n@demo.html';
  expect(refusal(again)).toMatch(/artifacts\/a\.png was not found[^]*demo\.html was not/);
  const { parts } = file(
    `=== question\nKeep [it](artifacts/map.html)?\n=== screens\n![Today](${next_picture})\n=== demo\n@${html.demo}`,
  );
  expect(parts).toEqual({ changed: ['screens', 'demo', 'question'], removed: [], kept: ['idea'] });
  expect(read(database, id).pending_proposal!.body).toBe(
    `${plain.replace(picture, next_picture)}\n\n### Question\n\nKeep [it](/files/tickets/${id}/artifacts/map.html)?`,
  );
  expect(kept().sort()).toEqual([stored, next_stored].sort());
  // The round that was sent back still shows its own text and its own picture.
  expect(read(database, id).field_values[sent_back]).toBe(plain);
  expect(
    database.read((sql) => filed_card(sql, data.read_ticket(sql, id), sent_back))!.card.values,
  ).toMatchObject({ screens: [{ caption: 'Today', address: picture }] });

  // Risk: the card of an old round loses a part, because the address of a copy is longer than the
  // limit of the text or no longer names the picture. Or a round refuses a picture of an old one.
  const rounds = structured();
  write_artifact(rounds, 'a.png');
  const linked = whole.replace('One day at a time.', '[a](artifacts/a.png)');
  file(linked, { 'artifacts/a.png': await upload(rounds) }, rounds);
  const send_back = async (round_field: string) => {
    const command = {
      decision: 'send_back',
      field: round_field,
      proposal_id: read(database, rounds).proposal_id,
    } as const;
    database.write((tx) => apply(tx, 'decide', rounds, `back ${round_field}`, command, OWNER, now));
    await copy_sent_back_files(
      database,
      db_path,
      uploads,
      rounds,
      () => now,
      async (save) => save(),
    );
  };
  const card_of = (round_field: string) =>
    database.read((sql) => filed_card(sql, data.read_ticket(sql, rounds), round_field))!.card
      .values as { idea: string; screens: { address: string }[]; demo: { address: string } };
  await send_back(sent_back);
  const oldest = card_of(sent_back);
  expect(oldest.idea).toMatch(/^\[a\]\(\/files\/tickets\/\w+\/filed\/f_\w+\/a\.png\)$/);
  const old_picture = oldest.screens[0]!.address;
  expect(old_picture).toMatch(/\/filed\/f_\w+\/a\.png$/);
  file(`=== screens\n![Old](${old_picture})\n=== demo\n@${oldest.demo.address}`, {}, rounds);
  const reused = card_of(`${sent_back}_2`);
  expect(reused.screens[0]!.address).not.toBe(old_picture);
  await send_back(`${sent_back}_2`);
  // The next round starts with that picture, and files another part only.
  file('=== idea\nShort.', {}, rounds);

  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: db_path,
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const app = await createApp(config, { database, areas: [{ prefix: '', routes: file_routes }] });
  try {
    expect((await app.inject({ url: picture })).rawPayload).toEqual(PNG);
    for (const values of [oldest, reused, card_of(`${sent_back}_3`)])
      expect((await app.inject({ url: values.screens[0]!.address })).rawPayload).toEqual(PNG);
    expect((await app.inject({ url: picture.replace(id, other) })).statusCode).toBe(404);
    // HTML of an agent never runs as a page of Regular Staff.
    const page = await app.inject({ url: html.demo });
    expect(page.headers['content-security-policy']).toBe('sandbox allow-scripts allow-forms');
    expect(page.body).toMatch(
      /<iframe sandbox="allow-scripts allow-forms" srcdoc="[^"]*<p>Hi<\/p>"/,
    );
  } finally {
    await app.close();
  }

  // A release that does not know parts changed the text, so the parts are out of date.
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET pending_proposal=json_set(pending_proposal,'$.body','x') WHERE id=?",
      [id],
    ),
  );
  expect(shown()).toBeUndefined();

  field = sent_back;
  // Below the ceiling the parts settle at once. Then plain text cannot replace them, because the
  // card would still show the old parts.
  edit(database, read(database, other), { ceiling: 'needs_implementation' });
  file(whole, { 'artifacts/a.png': await upload(other) }, other);
  const settled = read(database, other);
  expect(settled.stage).toBe('needs_implementation');
  expect(database.read((sql) => has_current_filed_text(sql, settled, field))).toBe(true);
  expect(() =>
    edit(database, settled, {
      field_values: { [field]: 'New' },
      replaced_field_values: { [field]: settled.field_values[field]! },
    }),
  ).toThrow('Text cannot replace it');
  // A person edits the parts as text, with the checks of the Worker. The HTML is not in that text,
  // and it stays. A text that somebody else changed since is not replaced.
  const card = () => database.read((sql) => filed_card(sql, data.read_ticket(sql, other), field))!;
  const { editable_text: before, card: drawn } = card();
  expect(before).not.toContain('=== demo');
  const save = (text: string, replaced = before) =>
    edit(database, read(database, other), {
      filed_texts: { [field]: text },
      replaced_filed_texts: { [field]: replaced },
    });
  expect(() => save(before.replace('One day', 'x'.repeat(30)))).toThrow(
    /Not saved[^]*idea[^]*limit is 20/,
  );
  expect(() => save(`${before}\n=== demo\n<p>New</p>`)).toThrow('It stays as it is');
  save(before.replace('One day', 'Two days'));
  expect(() => save(before)).toThrow('changed since you read it');
  const after = read(database, other);
  expect(after.field_values[field]).toContain('Two days at a time.');
  expect(after.field_approvals[field]).toMatchObject({ method: 'unknown', principal: null });
  const values = { ...drawn.values, idea: 'Two days at a time.' };
  expect(card().card).toEqual({ ...drawn, edited_at: now, values });
  // An open page must read the parts again, also when an edit leaves the plain text as it was.
  const cost = (text: string) => {
    const { editable_text } = card();
    save(`${editable_text.split('\n=== cost')[0]}\n=== cost\n${text}`, editable_text);
    return {
      plain: read(database, other).field_values[field],
      revision: database.read((sql) => field_revision(sql, other, field)),
    };
  };
  const [first, second] = [cost('1250'), cost('1,250')];
  expect(second.plain).toBe(first.plain);
  expect(second.revision).not.toBe(first.revision);

  // The Worker type page shows the last approved result, also when nobody had to review it. A
  // proposal that waits is not one.
  const example = (at: string) =>
    database.read((sql) => read_stage_example(sql, { worker_type: 'coding', stage: at }));
  expect(example(stage)).toEqual({ card: card().card, text: null });
  expect(example('needs_implementation')).toEqual({ card: null, text: null });

  // Risk: HTML that a person adds takes the name of the HTML that stands there, and replaces it.
  const notes = structured([
    { id: 'sum', label: 'Sum', kind: 'text', guidance: '' },
    { id: 'notes', label: 'Notes', kind: 'anything', guidance: '' },
  ]);
  edit(database, read(database, notes), { ceiling: 'needs_implementation' });
  file('=== sum\nOne\n=== notes\n<p>ORIGINAL</p>', {}, notes);
  const { editable_text: one_page } = database.read((sql) =>
    filed_card(sql, data.read_ticket(sql, notes), field)!,
  );
  edit(database, read(database, notes), {
    filed_texts: { [field]: `${one_page}\n\n<p>NEW</p>` },
    replaced_filed_texts: { [field]: one_page },
  });
  const pages = [...read(database, notes).field_values[field]!.matchAll(/filed\/(\w+)\//g)];
  expect(
    pages.map(([, sha256]) =>
      database.read((sql) =>
        sql.get('SELECT html FROM ticket_filed_html WHERE ticket_id=? AND sha256=?', [
          notes,
          sha256!,
        ]),
      ),
    ),
  ).toEqual([{ html: '<p>ORIGINAL</p>' }, { html: '<p>NEW</p>' }]);

  // The HTML of a design stays while a Ticket, a schedule or a change of The Boss names it.
  const designs = () => database.read((sql) => sql.all('SELECT html FROM stage_designs')).length;
  const keep = (html: string) =>
    database.write((tx) => {
      const stages = workflow.stages.map((s) => (s.id === stage ? { ...s, design: { html } } : s));
      return JSON.stringify(keep_stage_designs(tx, { ...workflow, stages }));
    });
  const used = keep('<b>1</b>');
  const on_schedule = keep('<b>2</b>');
  const undone = keep('<b>3</b>');
  keep('<b>4</b>');
  database.write((tx) => {
    tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [used, id]);
    tx.run(
      "INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,ticket) VALUES('s','chief','chief','Weekly','{}',?)",
      [JSON.stringify({ workflow: JSON.parse(on_schedule) })],
    );
    tx.run(
      "INSERT INTO proposal_messages(message_id,worker_type,stage,words,sent_at,before_json) VALUES('m','coding',?,'Shorter',1,?)",
      [stage, undone],
    );
    remove_unused_stage_designs(tx);
  });
  expect(designs()).toBe(3);
  await a_worker_designs_the_card_of_one_proposal(database, (ticket) =>
    copy_sent_back_files(
      database,
      db_path,
      uploads,
      ticket,
      () => now,
      async (save) => save(),
    ),
  );

  // The Worker reads the parts, and not how the card looks.
  const { stages } = (ticket_json(settled) as { workflow: { stages: object[] } }).workflow;
  expect(stages.filter((s) => 'structure' in s)).toHaveLength(1);
  expect(stages.filter((s) => 'design' in s)).toEqual([]);

  // A Brief that comes with its Ticket passes the same check. No file can come with it.
  const brief_parts = (parts: ProposalStructure, brief: string) =>
    create(database, {
      settle_kickoff: false,
      brief,
      workflow: {
        ...workflow,
        specialist_skill: null,
        stages: workflow.stages.map(({ structure: _, design: __, ...s }, i) =>
          i ? s : { ...s, structure: parts },
        ),
      },
    });
  const briefed = brief_parts([structure[0]!, structure[2]!], '=== idea\nGo\n=== demo\n<p>x</p>');
  expect(briefed.pending_proposal?.body ?? briefed.field_values.brief).toMatch(
    /^### The idea\n\nGo\n\n### Try it\n\n\[Open the HTML\]/,
  );
  expect(() => brief_parts([structure[1]!], '=== screens\n![T](artifacts/a.png)')).toThrow(
    'Leave its Brief empty',
  );

  // The copies stay while a text names them, and leave after their Ticket does.
  const folder = join(dirname(db_path), 'files', 'proposal-files', id);
  const clean = () =>
    remove_unnamed_proposal_files(() => database.read(stored_proposal_files), db_path);
  for (const name of [stored!, next_stored!]) utimesSync(join(folder, name), 1000, 1000);
  await clean();
  expect(readdirSync(folder).sort()).toEqual([stored, next_stored].sort());
  database.write((tx) => tx.run('DELETE FROM tickets WHERE id=?', [id]));
  await clean();
  expect(readdirSync(dirname(folder)).sort()).toEqual([other, rounds].sort());
  // Its files stand in the same folder, so it comes after the checks of that folder.
  await one_text_keeps_its_own_sealed_copies_and_the_iphone_gets_a_link();
});

// Risk: a proposal that shows code or Markdown loses the lines that look like headings.
function content_that_looks_like_a_heading_stays_content() {
  const parts: ProposalStructure = [
    { id: 'code', kind: 'text', label: 'Code', guidance: '' },
    {
      id: 'flats',
      kind: 'items',
      label: 'Flat',
      guidance: '',
      max: 2,
      parts: [
        { id: 'name', kind: 'text', label: 'Name', guidance: '' },
        { id: 'rent', kind: 'number', label: 'Rent', unit: '€', guidance: '' },
      ],
    },
  ];
  const file = (text: string) =>
    read_filing(parts, text, {
      last: null,
      change: { html: (_html, name) => name, file: (path) => path },
      find: () => null,
    });
  const code = '```\n=== flats\n--- name\n```\n === flats\n\n---\nAfter a line';
  const flat = (name: string, rent: string) => `=== flats\n--- name\n${name}\n--- rent\n${rent}\n`;
  const filing = file(`=== code\n${code}\n${flat('Graça', '1,250')}${flat('Alfama', '€990')}`);
  if (filing.refusal !== null) throw new Error(filing.refusal);
  expect(filing.values).toEqual({
    code,
    flats: [
      { name: 'Graça', rent: '1250' },
      { name: 'Alfama', rent: '990' },
    ],
  });
  expect(filed_values(parts, filing.text)).toEqual(filing.values);
  // The refusal says which item is wrong.
  const wrong = file(`=== code\nx\n${flat('A', '1')}${flat('B', 'cheap')}${flat('C', '3')}`);
  expect(wrong.refusal).toMatch(/flats 2.*rent/);
  expect(wrong.refusal).toContain('takes up to 2 items');
}

// Risk: a card that the Worker designed is gone when nobody reviews the stage, hides words from the
// Reviewer, stays after a refusal, replaces the look of an author, or reads as a change of stages.
async function a_worker_designs_the_card_of_one_proposal(
  database: Database,
  copy_files: (ticket_id: string) => Promise<unknown>,
) {
  const ticket = (design?: object, structure?: ProposalStructure) => {
    const { id, workflow, stage } = create(database);
    const stages = workflow.stages.map((s) => (s.id === stage ? { ...s, design, structure } : s));
    database.write((tx) =>
      tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [
        JSON.stringify({ ...workflow, stages }),
        id,
      ]),
    );
    return id;
  };
  const file = (id: string, body: string, card?: unknown) =>
    database.write((tx) =>
      apply(tx, 'propose', id, { body, principal: worker(id), now, files: null, card }),
    );
  const stage_of = (id: string, number = 0) =>
    read(database, id).workflow.stages.filter((s) => s.design && 'by' in s.design)[number]!;
  const card_of = (id: string, number = 0) => {
    const field = stage_of(id, number).gating_field!;
    return database.read((sql) => filed_card(sql, data.read_ticket(sql, id), field))?.card;
  };

  const structure: ProposalStructure = [
    { id: 'pick', kind: 'text', label: 'Pick', guidance: 'One.' },
    {
      id: 'flats',
      kind: 'items',
      label: 'Flats',
      guidance: 'All.',
      parts: [{ id: 'rent', kind: 'number', label: 'Rent', guidance: 'Euros.' }],
    },
  ];
  const html = '<h1>{{pick}}</h1>{{#flats}}<p>{{rent}}</p>{{/flats}}';
  const body = '=== pick\nOslo\n=== flats\n--- rent\n900';
  const unreviewed = ticket({ by: 'worker' });
  edit(database, read(database, unreviewed), { ceiling: 'needs_implementation' });
  const told = data.stages_for_worker(read(database, unreviewed).workflow);

  const hides = {
    structure,
    design: { html: '<h1>{{pick}}</h1>{{#flats}}<p>A flat</p>{{/flats}}' },
  };
  expect(() => file(unreviewed, body, hides)).toThrow('does not show flats.rent');
  const costs = {
    id: 'costs',
    kind: 'table',
    label: 'Costs',
    guidance: 'All.',
    columns: ['For', 'Euros', 'Note'],
  };
  const with_costs = `${body}\n=== costs\n| For | Euros | Note |\n|---|---|---|\n| Rent | 5 | |`;
  for (const [marks, missing] of [
    [
      '{{costs}}',
      'costs (write {{#costs}} {{For}} {{Euros}} {{/costs}} or <part name="costs"></part>)',
    ],
    ['{{#costs}}<h2>Costs</h2>{{costs}}{{/costs}}', 'costs'],
    ['<!-- {{#costs}}{{Euros}}{{/costs}} <part name="costs"></part> -->', 'costs'],
    [
      '{{#costs}}{{For}}{{/costs}}',
      'costs.Euros (write {{#costs}} {{Euros}} {{/costs}} or <part name="costs"></part>)',
    ],
    ['{{#costs}}{{For}}{{#Note}}{{Euros}}{{/Note}}{{/costs}}', 'costs.Euros'],
    ['{{^costs}}<part name="costs"></part>{{/costs}}', 'costs'],
  ]) {
    const card = { structure: [...structure, costs], design: { html: html + marks } };
    expect(() => file(unreviewed, with_costs, card)).toThrow(`does not show ${missing}`);
  }
  const pictures: ProposalStructure = [
    { id: 'shots', kind: 'images', label: 'Shots', guidance: 'All.' },
  ];
  const shots = (caption: string) => ({ shots: [{ caption, path: 'artifacts/a.png' }] });
  const picture = (inside: string) => `{{#shots}}<img src="{{file}}"${inside}{{/shots}}`;
  const no_caption =
    'shots.caption (write {{#shots}} {{caption}} {{/shots}} or <part name="shots"></part>)';
  expect(parts_not_drawn(picture('>'), pictures, shots('Now'))).toEqual([no_caption]);
  expect(parts_not_drawn(picture(' alt="{{caption}}">'), pictures, shots('Now'))).toEqual([
    no_caption,
  ]);
  expect(parts_not_drawn(picture('>{{caption}}'), pictures, shots('Now'))).toEqual([]);
  expect(parts_not_drawn(picture('>'), pictures, shots(''))).toEqual([]);
  file(ticket({ by: 'worker' }), with_costs, {
    structure: [...structure, costs],
    design: { html: `${html}{{#costs}}{{For}} {{Euros}}{{/costs}}` },
  });
  const plain_items = { structure, design: { html: '<h1>{{pick}}</h1>{{flats}}' } };
  expect(() => file(unreviewed, body, plain_items)).toThrow(
    'does not show flats.rent (write {{#flats}} {{rent}} {{/flats}})',
  );
  expect(() => file(unreviewed, body, { design: { html } })).toThrow('bring them');
  expect(stage_of(unreviewed).design).toEqual({ by: 'worker' });

  file(unreviewed, body, { structure, design: { html } });
  const settled = read(database, unreviewed);
  expect(settled.stage).toBe('needs_implementation');
  expect(card_of(unreviewed)).toMatchObject({ structure, values: { pick: 'Oslo' } });
  expect(card_of(unreviewed)!.design).toHaveProperty('html');
  expect(data.stages_for_worker(settled.workflow)).toBe(told);

  // After Send back, one part comes alone, new parts replace all, and one text drops the card.
  // A stage without parts and design needs no word of its author.
  const reviewed = ticket();
  const told_before = data.stages_for_worker(read(database, reviewed).workflow);
  file(reviewed, body, { structure, design: { html } });
  expect(data.stages_for_worker(read(database, reviewed).workflow)).toBe(told_before);
  const { proposal_id } = read(database, reviewed);
  const field = stage_of(reviewed).gating_field!;
  const back = { decision: 'send_back', field, proposal_id } as const;
  database.write((tx) => apply(tx, 'decide', reviewed, 'back own card', back, OWNER, now));
  await copy_files(reviewed);
  file(reviewed, '=== pick\nRome');
  expect(card_of(reviewed, 1)).toMatchObject({
    design: card_of(reviewed)!.design,
    values: { pick: 'Rome', flats: [{ rent: '900' }] },
  });
  const other_parts = [
    { id: 'flats', kind: 'text', label: 'Flats', guidance: 'All.' },
    { id: 'why', kind: 'text', label: 'Why', guidance: 'One.', optional: true },
  ];
  file(reviewed, '=== flats\nNone.', { structure: other_parts });
  expect(card_of(reviewed, 1)).toMatchObject({ design: null, values: { flats: 'None.' } });
  file(reviewed, 'Just words.');
  expect(card_of(reviewed, 1)).toBeUndefined();
  expect(read(database, reviewed).pending_proposal!.body).toBe('Just words.');
  expect(card_of(reviewed)!.values).toMatchObject({ pick: 'Oslo' });

  // A text in parts without its card is refused. One that is already stored shows without marks.
  const lost = ticket();
  expect(() => file(lost, body)).toThrow('no card came with it');
  file(lost, 'Words.\n=== pick\nOslo');
  const marked = `${body}\n=== page\n@artifacts/map.html\n\`\`\`\n=== code\n\`\`\``;
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET pending_proposal=json_set(pending_proposal,'$.body',?),field_values=json_set(field_values,'$.brief',?) WHERE id=?",
      [marked, marked, lost],
    ),
  );
  const shown = `### Pick\n\nOslo\n### Flats\n\n**Rent**\n\n900\n### Page\n\n[Open the file](/files/tickets/${lost}/artifacts/map.html)\n\`\`\`\n=== code\n\`\`\``;
  database.read((sql) => {
    for (const seen of [ticket_detail(sql, lost, now, OWNER), workspace_ticket(sql, lost, OWNER)])
      expect(seen).toMatchObject({ pending_proposal: { body: shown } });
    expect(workspace_field(sql, lost, 'brief', OWNER).value).toBe(shown);
  });
  edit(database, read(database, lost), {
    field_values: { brief: 'New' },
    replaced_field_values: { brief: shown },
  });
  expect(read(database, lost).field_values.brief).toBe('New');

  for (const own of [ticket(undefined, structure), ticket({ layout: ['pick'] }, structure)])
    expect(() => file(own, body, { design: { html } })).toThrow('author');
}
