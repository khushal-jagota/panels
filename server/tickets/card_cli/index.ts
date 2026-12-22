/** The commands that show a card before or after a proposal: `structure ...` and `ticket preview`. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, json, send } from '../../cli/http.ts';
import { read_json_input, read_text } from '../../cli/input.ts';
import { read_design_files } from '../../cli/stage_designs.ts';
import { is_record } from '../../core/records.ts';
import { read_served_file } from '../../files/cli/index.ts';
import { design_address } from '../logic/proposal_parts/addresses.ts';
import { card_values } from '../logic/proposal_parts/card.ts';
import {
  HTML_PART_LIMIT_BYTES,
  type CardValues,
  type ProposalCard,
  type ProposalPart,
  type ProposalStructure,
  type StageDesign,
} from '../logic/proposal_parts/contracts.ts';
import {
  filing_instructions,
  named_files,
  part_instructions,
  problem_lines,
  read_filing,
  send_html_apart,
} from '../logic/proposal_parts/filing.ts';
import { is_items } from '../logic/proposal_parts/kinds.ts';
import { sample_filing } from '../logic/proposal_parts/sample.ts';
import {
  names_saved_design,
  read_stage_settings,
  type StageSettings,
} from '../logic/proposal_parts/settings.ts';
import { draw_card, type DrawnFile } from './draw.ts';

const SHAPE = 'structure file';
const IMAGE_TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};
const media_type = (path: string) =>
  IMAGE_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
/** The transport keeps exact numbers as objects. The rules here read plain ones. */
const plain = <Value>(value: Value): Value => JSON.parse(json(value ?? null));
const screens = (count: number) =>
  `The card takes ${count} phone screen${count === 1 ? '' : 's'}. Open the images and look at them.`;

type Shape = StageSettings & { structure: ProposalStructure };
/** The two keys of a stage. One refusal names every mistake. `structure show` adds a version. */
async function read_shape(inv: Invocation): Promise<Shape & { version?: unknown }> {
  const { version, ...shape } = plain(await read_json_input(inv, SHAPE));
  await read_design_files(inv, [shape]);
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
      `The ${SHAPE} is not right yet:\n${problem_lines(all)}\nUse: panels structure schema`,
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
  if (!/^===/m.test(text))
    fail_validation(
      inv,
      `${content} has no === lines. Write it as the Worker will file it. ${part_instructions(structure)}`,
      { keep_lines: true },
    );
  return { text, read: (path: string) => readFile(resolve(folder, path)).catch(() => null) };
}

async function preview_structure(inv: Invocation): Promise<CommandResult> {
  const { structure, design = null } = await read_shape(inv);
  if (design && 'html' in design && names_saved_design(design.html))
    fail_validation(
      inv,
      'design.html names HTML that Regular Staff keeps, and a preview needs the HTML itself. Get it with panels worker-type show NAME --out DIR. That writes a file for each design. Name the file here: {"html": "@FILE.html"}.',
    );
  const content = await read_content(inv, structure);
  // The check asks for each file at once, so they are read first.
  const files = new Map<string, Buffer>();
  const apart = send_html_apart(structure, content.text);
  for (const path of named_files(structure, apart.text)) {
    const bytes = await content.read(path);
    if (bytes) files.set(path, bytes);
  }
  for (const [path, html] of apart.html) files.set(path, Buffer.from(html));
  const filing = read_filing(structure, apart.text, {
    last: null,
    own_path: (path) => path,
    take_html: () => {},
    find(path, kind) {
      const bytes = files.get(path);
      if (!bytes) return `${path} was not found. Paths count from the folder of the content file.`;
      if (kind === 'images' && !media_type(path).startsWith('image/'))
        return `${path} is not a picture that Regular Staff can show. Use a PNG, JPEG, WebP or GIF file.`;
      return kind === 'html' && bytes.length > HTML_PART_LIMIT_BYTES
        ? `${path} is larger than ${HTML_PART_LIMIT_BYTES / 1024} KB.`
        : null;
    },
  });
  if (filing.refusal !== null) return fail_validation(inv, filing.refusal, { keep_lines: true });
  const address = (path: string) => `/files/preview/${encodeURIComponent(path)}`;
  const DESIGN = 'design/card.html';
  if (design && 'html' in design) files.set(DESIGN, Buffer.from(design.html));
  const card: ProposalCard = {
    structure,
    design: design && 'html' in design ? { html: address(DESIGN) } : (design as StageDesign | null),
    values: card_values(structure, filing.values, {
      text: (value) => value,
      address,
      byte_count: (path) => files.get(path)?.length ?? 0,
    }),
    edited_at: null,
  };
  const { files: images, phone_screens } = await draw_card(
    inv,
    { title: 'Preview', label: 'Proposal', card },
    {
      name: 'card',
      themes: ['light', 'dark'],
      async read(asked) {
        const path = decodeURIComponent(asked.slice('/files/preview/'.length));
        const bytes = files.get(path);
        return bytes ? { bytes, media_type: media_type(path) } : null;
      },
    },
  );
  const agent_text = filing_instructions(structure);
  return emit(
    { files: images, phone_screens, agent_text },
    inv.values.as_json,
    [
      images.join('\n'),
      screens(phone_screens),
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
      { structure: now.structure ?? [], ...(design && { design }), version: now.version },
      { indent: 2, ensure_ascii: false },
    ) + '\n',
  );
  return emit(
    { ...now, files },
    as_json,
    [
      files.join('\n'),
      `Message for ${now.stage} of ${now.worker_type}: ${now.words}`,
      ...(now.structure ? [] : ['This Stage has no parts now. Its proposal is free text.']),
      `Change only what the message asks for, and keep version. Then save and answer: panels structure answer ${message_id} --input-json ${files[0]}`,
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
function card_addresses(card: ProposalCard): Map<string, 'text/html' | 'file'> {
  const found = new Map<string, 'text/html' | 'file'>();
  const walk = (parts: readonly ProposalPart[], values: CardValues) => {
    for (const part of parts) {
      const value = values[part.id];
      if (value === undefined) continue;
      if (is_items(part)) for (const item of value as CardValues[]) walk(part.parts, item);
      else if (part.kind === 'images')
        for (const image of value as { address: string }[]) found.set(image.address, 'file');
      else if (part.kind === 'html') found.set((value as { address: string }).address, 'text/html');
    }
  };
  walk(card.structure, card.values);
  if (card.design && 'html' in card.design) found.set(card.design.html, 'text/html');
  return found;
}

async function preview_ticket(inv: Invocation): Promise<CommandResult> {
  const { ticket_id, field: named_field, as_json } = inv.values;
  const ticket = await send(inv, 'GET', '/api/tickets', {
    params: { detail: 'full', id: ticket_id },
  });
  const structured: string[] = ticket.workflow.stages
    .filter((stage: { structure?: unknown }) => stage.structure)
    .map((stage: { gating_field: string }) => stage.gating_field);
  const field =
    named_field ??
    (structured.includes(ticket.pending_proposal?.field)
      ? ticket.pending_proposal.field
      : structured.findLast((id) => ticket.filed_texts?.[id]));
  const answer =
    field &&
    structured.includes(field) &&
    (await send(
      inv,
      'GET',
      `/api/tickets/${encodeURIComponent(ticket_id)}/workspace/fields/${encodeURIComponent(field)}`,
    ));
  const card: ProposalCard | undefined = is_record(answer)
    ? plain(answer.card as ProposalCard)
    : undefined;
  if (!card)
    return fail_validation(
      inv,
      named_field
        ? `${ticket_id} has no proposal with parts for "${named_field}".`
        : `${ticket_id} has no proposal with parts. Read its text with panels ticket show ${ticket_id}.`,
    );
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
        const address = [...addresses.keys()].find((one) => one === asked);
        if (!address) return null;
        if (!kept.has(address))
          kept.set(
            address,
            read_served_file(inv, address).then((bytes) => ({
              bytes,
              media_type:
                addresses.get(address) === 'text/html'
                  ? 'text/html'
                  : media_type(decodeURIComponent(address)),
            })),
          );
        return kept.get(address)!;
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
      const { STRUCTURE_GUIDE } = await import('./guide.ts');
      return emit({ guide: STRUCTURE_GUIDE }, inv.values.as_json, STRUCTURE_GUIDE);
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
