import { CLI_COMMAND } from '../../cli/command_name.ts';
/** The commands that show a card before or after a proposal: `structure ...` and `ticket preview`. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, json, send } from '../../cli/http.ts';
import { read_json_input, read_text } from '../../cli/input.ts';
import { read_design_files } from '../../cli/stage_designs.ts';
import { read_served_file } from '../../files/cli/index.ts';
import { find_artifact } from '../../cli/proposal_files.ts';
import { file_type } from '../../files/mime.ts';
import { design_address, filed_address } from '../logic/proposal_parts/addresses.ts';
import { shown_kind } from '../logic/proposal_parts/content.ts';
import { card_values } from '../logic/proposal_parts/card.ts';
import {
  ANYTHING,
  card_of_text,
  is_one_text,
  shape_of,
  type ProposalCard,
  type ProposalStructure,
  type StageDesign,
} from '../logic/proposal_parts/contracts.ts';
import {
  change_references,
  filing_instructions,
  named_files,
  part_instructions,
  problem_lines,
  read_filing,
} from '../logic/proposal_parts/filing.ts';
import { sample_filing } from '../logic/proposal_parts/sample.ts';
import {
  names_saved_design,
  parts_not_drawn,
  read_stage_settings,
  type StageSettings,
} from '../logic/proposal_parts/settings.ts';
import { draw_card, type DrawnFile } from './draw.ts';

const SHAPE = 'structure file';
const media_type = (path: string) => file_type(path).mime;
/** The transport keeps exact numbers as objects. The rules here read plain ones. */
const plain = <Value>(value: Value): Value => JSON.parse(json(value ?? null));
const screens = (count: number) =>
  `The card takes ${count} phone screen${count === 1 ? '' : 's'}. Open the images and look at them.`;

type Shape = StageSettings & { structure: ProposalStructure };
/** The parts that the current Stage of the calling Worker has. */
async function own_parts(inv: Invocation): Promise<ProposalStructure | undefined> {
  const own_ticket = inv.environment.REGULAR_STAFF_TICKET_ID;
  if (!own_ticket) return undefined;
  const ticket = await send(inv, 'GET', `/api/tickets/${own_ticket}/worker-self`);
  const stage = ticket.workflow.stages.find((one: { id: string }) => one.id === ticket.stage);
  return stage?.structure ? plain(stage.structure) : undefined;
}
/** The two keys of a stage. One refusal names every mistake. `structure show` adds a version. */
async function read_shape(inv: Invocation): Promise<Shape & { version?: unknown }> {
  const { version, ...shape } = plain(await read_json_input(inv, SHAPE));
  await read_design_files(inv, [shape], inv.environment.REGULAR_STAFF_TICKET_ID);
  // A Worker that designs one proposal of a Stage with parts sends only a design.
  if (inv.command.path[1] === 'preview' && shape.structure === undefined)
    shape.structure = await own_parts(inv);
  const extra = Object.keys(shape).filter((key) => !['structure', 'design'].includes(key));
  const { settings, problems } = read_stage_settings({
    structure: shape.structure ?? null,
    design: shape.design,
  });
  const all = [
    ...extra.map((key) => [key, 'is not a key here. Use one of: structure, design.'] as const),
    ...problems,
  ];
  if (all.length)
    fail_validation(
      inv,
      `The ${SHAPE} is not right yet:\n${problem_lines(all)}\nUse: ${CLI_COMMAND} structure schema`,
      { keep_lines: true },
    );
  return { ...(settings as Shape), ...(version !== undefined && { version }) };
}

/** A filing on this computer: its own files, or the sample. */
async function read_content(inv: Invocation, structure: ProposalStructure) {
  const { content } = inv.values;
  if (content == null) {
    const { text, files } = sample_filing(structure);
    return {
      text,
      read: async (path: string) => (files.has(path) ? Buffer.from(files.get(path)!) : null),
    };
  }
  const folder = dirname(resolve(content));
  const text = await readFile(content, 'utf8').catch((error: Error) =>
    fail_validation(inv, `cannot read ${content} (${error.message})`, { cause: error }),
  );
  if (!is_one_text(structure) && !/^===/m.test(text))
    fail_validation(
      inv,
      `${content} has no === lines. Write it as the Worker will file it. ${part_instructions(structure)}`,
      { keep_lines: true },
    );
  return {
    text,
    read: (path: string) =>
      readFile(resolve(folder, path)).catch(() => {
        const own = find_artifact(inv, inv.environment.REGULAR_STAFF_TICKET_ID ?? '', path);
        return own ? readFile(own) : null;
      }),
  };
}

/** An agent has an open stdin that never ends, so a preview reads it only on request. */
async function read_preview_shape(inv: Invocation): Promise<Shape> {
  if (inv.values.input_json != null) return read_shape(inv);
  if (inv.values.content == null)
    fail_validation(
      inv,
      `name the ${SHAPE} with --input-json FILE, the text with --content FILE, or both`,
    );
  return { structure: (await own_parts(inv)) ?? ANYTHING };
}
async function preview_structure(inv: Invocation): Promise<CommandResult> {
  const { structure, design = null } = await read_preview_shape(inv);
  if (design && 'html' in design && names_saved_design(design.html))
    fail_validation(
      inv,
      `design.html names HTML that Regular Staff keeps, and a preview needs the HTML itself. Get it with ${CLI_COMMAND} worker-type show NAME --out DIR. That writes a file for each design. Name the file here: {"html": "@FILE.html"}.`,
    );
  const content = await read_content(inv, structure);
  // The check asks for each file at once, so they are read first.
  const files = new Map<string, Buffer>();
  const text = change_references(structure, content.text, {
    html(html, path) {
      files.set(path, Buffer.from(html));
      return path;
    },
    file: () => null,
  });
  for (const path of named_files(structure, text)) {
    const bytes = files.has(path) ? null : await content.read(path);
    if (bytes) files.set(path, bytes);
  }
  const filing = read_filing(structure, text, {
    last: null,
    change: {
      html: (_html, path) => path,
      file: (path, part) => (part.kind === 'anything' && !shown_kind(path) ? null : path),
    },
    find(path, kind) {
      const bytes = files.get(path);
      if (!bytes) return `${path} was not found. Paths count from the folder of the content file.`;
      if (kind === 'images' && !media_type(path).startsWith('image/'))
        return `${path} is not a picture that Regular Staff can show. Use a PNG, JPEG, WebP or GIF file.`;
      return null;
    },
  });
  if (filing.refusal !== null) return fail_validation(inv, filing.refusal, { keep_lines: true });
  const plain_text = !design && is_one_text(structure);
  const paths = new Map<string, string>();
  const address = (path: string) => {
    // Review recognizes live pages in text by their filed address.
    const url =
      plain_text && media_type(path) === 'text/html'
        ? filed_address('t_prev1ew0', String(paths.size), path)
        : `/files/preview/${encodeURIComponent(path)}`;
    paths.set(url, path);
    return url;
  };
  const DESIGN = 'design/card.html';
  if (design && 'html' in design) files.set(DESIGN, Buffer.from(design.html));
  const card: ProposalCard = {
    structure,
    design: design && 'html' in design ? { html: address(DESIGN) } : (design as StageDesign | null),
    values: card_values(structure, filing.values, {
      text: (value) => value,
      address: (path) => (files.has(path) ? address(path) : ''),
      byte_count: (path) => files.get(path)?.length ?? 0,
    }),
    edited_at: null,
  };
  const { files: images, phone_screens } = await draw_card(
    inv,
    { title: 'Preview', label: 'Proposal', card },
    {
      name: 'card',
      measure_live_pages: plain_text,
      themes: ['light', 'dark'],
      async read(asked) {
        const path = paths.get(asked);
        if (path === undefined) return null;
        const bytes = files.get(path);
        return bytes ? { bytes, media_type: media_type(path) } : null;
      },
    },
  );
  const not_drawn =
    design && 'html' in design ? parts_not_drawn(design.html, structure, filing.values) : [];
  const agent_text = filing_instructions(structure);
  return emit(
    { files: images, phone_screens, agent_text },
    inv.values.as_json,
    [
      images.join('\n'),
      screens(phone_screens),
      ...(not_drawn.length
        ? [`The design does not show ${not_drawn.join(', ')}. The reader would not see it.`]
        : []),
      `The agent will read this text (about ${Math.round(agent_text.length / 4)} tokens):`,
      agent_text,
    ].join('\n\n'),
  );
}

async function save_structure(inv: Invocation): Promise<CommandResult> {
  const { worker_type, stage: stage_id, as_json } = inv.values;
  const { version: _version, ...settings } = await read_shape(inv);
  const record = await send(inv, 'GET', `/api/worker-types/${encodeURIComponent(worker_type)}`);
  const stages = record.stages as { id: string; gating_field: string | null; design?: unknown }[];
  const stage = stages.find((one) => one.id === stage_id || one.gating_field === stage_id);
  if (!stage)
    return fail_validation(
      inv,
      `${worker_type} has no Stage "${stage_id}". Use one of: ${stages.map((one) => one.id).join(', ')}.`,
    );
  // The save is refused if somebody changed the Worker type since this read.
  const saved = await send(inv, 'POST', '/api/worker-types', {
    json_body: {
      ...record,
      stages: stages.map((one) => {
        if (one !== stage) return one;
        const { structure: _, design: __, ...rest } = one as Record<string, unknown>;
        return { ...rest, ...settings };
      }),
      edited_from: record,
    },
  });
  return emit(
    saved,
    as_json,
    [
      `${worker_type} saved. New Tickets get the structure at ${stage.id}. Existing Tickets keep what they have.`,
      ...(stage.design && !settings.design
        ? [
            `This removed the design that ${stage.id} had, because your file has none. The card now has the standard look.`,
          ]
        : []),
    ].join('\n'),
  );
}

/** The parts and the card that a message from the Worker type page is about, as files to change. */
async function show_message_stage(inv: Invocation): Promise<CommandResult> {
  const { message_id, out, as_json } = inv.values;
  const now = await send(inv, 'GET', `/api/proposal-messages/${encodeURIComponent(message_id)}`);
  const folder = resolve(out);
  await mkdir(folder, { recursive: true });
  const files = [join(folder, 'shape.json')];
  let design = now.design;
  if (design?.html) {
    files.push(join(folder, 'card.html'));
    await writeFile(files[1]!, await read_served_file(inv, design_address(design.html)));
    design = { html: '@card.html' };
  }
  await writeFile(
    files[0]!,
    json(
      { structure: shape_of(now), ...(design && { design }), version: now.version },
      { indent: 2, ensure_ascii: false },
    ) + '\n',
  );
  return emit(
    { ...now, files },
    as_json,
    [
      files.join('\n'),
      `Message for ${now.stage} of ${now.worker_type}: ${now.words}`,
      ...(now.structure
        ? []
        : ['This Stage names no structure, so it takes anything. The file says it in full.']),
      `Change only what the message asks for, and keep version. Then save and answer: ${CLI_COMMAND} structure answer ${message_id} --input-json ${files[0]}`,
    ].join('\n\n'),
  );
}

async function answer_message(inv: Invocation): Promise<CommandResult> {
  const { message_id, input_json, as_json } = inv.values;
  if (input_json === '-')
    fail_validation(inv, 'stdin holds the answer. Name the structure file with --input-json FILE.');
  const change = input_json == null ? null : await read_shape(inv);
  const answer = await read_text(inv, { inline: 'message', label: 'answer' });
  const result = await send(
    inv,
    'POST',
    `/api/proposal-messages/${encodeURIComponent(message_id)}/answer`,
    { json_body: { answer, change } },
  );
  return emit(
    result,
    as_json,
    change
      ? 'Saved. The page shows your answer with an Undo. New Tickets get the change.'
      : 'The page shows your answer. Nothing else changed.',
  );
}

/** Every file that a card names. The preview page can read these and nothing else. */
function card_addresses(card: ProposalCard): Set<string> {
  const { design, ...values } = card;
  const found = new Set(JSON.stringify(values).match(/\/files\/tickets\/[^\s"()<>\\]+/g));
  if (design && 'html' in design) found.add(design.html);
  return found;
}

async function preview_ticket(inv: Invocation): Promise<CommandResult> {
  const { ticket_id, field: named_field, as_json } = inv.values;
  const ticket = await send(inv, 'GET', '/api/tickets', {
    params: { detail: 'full', id: ticket_id },
  });
  const { pending_proposal: pending, field_values } = ticket;
  const field =
    named_field ??
    pending?.field ??
    ticket.workflow.stages.findLast(
      (stage: { gating_field: string | null }) => field_values[stage.gating_field ?? ''],
    )?.gating_field;
  const text = pending?.field === field ? pending?.body : field_values[field];
  if (!text)
    return fail_validation(inv, `${ticket_id} has no proposal${field ? ` for "${field}"` : ''}.`);
  const answer = await send(
    inv,
    'GET',
    `/api/tickets/${encodeURIComponent(ticket_id)}/workspace/fields/${encodeURIComponent(field)}`,
  );
  const card = plain((answer.card as ProposalCard | undefined) ?? card_of_text(text));
  const addresses = card_addresses(card);
  const kept = new Map<string, Promise<DrawnFile>>();
  const { files, phone_screens } = await draw_card(
    inv,
    {
      title: String(ticket.title),
      label:
        ticket.workflow.fields.find((one: { id: string }) => one.id === field)?.label ?? 'Proposal',
      card,
    },
    {
      name: `${ticket_id}-${field}`,
      themes: ['light'],
      async read(asked) {
        if (!addresses.has(asked)) return null;
        if (!kept.has(asked))
          kept.set(
            asked,
            read_served_file(inv, asked).then((bytes) => ({
              bytes,
              media_type: media_type(decodeURIComponent(asked)),
            })),
          );
        return kept.get(asked)!;
      },
    },
  );
  return emit(
    { files, phone_screens },
    as_json,
    [files.join('\n'), screens(phone_screens)].join('\n\n'),
  );
}

export async function run_card_command(inv: Invocation): Promise<CommandResult> {
  const path = inv.command.path.join(' ');
  switch (path) {
    case 'structure schema': {
      const { card_guide } = await import('./guide.ts');
      const guide = card_guide(inv.values.for);
      return emit({ guide }, inv.values.as_json, guide);
    }
    case 'structure preview':
      return preview_structure(inv);
    case 'structure save':
      return save_structure(inv);
    case 'structure show':
      return show_message_stage(inv);
    case 'structure answer':
      return answer_message(inv);
    case 'ticket preview':
      return preview_ticket(inv);
    default:
      throw new Error(`No card command handler for ${path}`);
  }
}
