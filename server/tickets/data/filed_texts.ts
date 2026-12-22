/** The text that a Worker filed for a stage with parts, and what Panels keeps beside it. */
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { SentFiles, Ticket } from '../contracts.ts';
import {
  design_address,
  filed_address,
  filed_reference,
  local_reference,
  open_text_links,
} from '../logic/proposal_parts/addresses.ts';
import {
  HTML_PART_LIMIT_BYTES,
  type CardValue,
  type CardValues,
  type FiledFile,
  type FiledHtml,
  type FiledParts,
  type PartValue,
  type PartValues,
  type ProposalCard,
  type ProposalPart,
  type ProposalStructure,
  type StageDesign,
} from '../logic/proposal_parts/contracts.ts';
import {
  agent_text,
  editable_text,
  filed_values,
  named_files,
  read_filing,
} from '../logic/proposal_parts/filing.ts';
import { is_items } from '../logic/proposal_parts/kinds.ts';
import { gating_field } from '../logic/rules/stages.ts';
import { plain_text } from '../logic/proposal_parts/plain_text.ts';
import type { WorkflowDefinition } from '../../worker_types/contracts.ts';

export interface FiledText {
  readonly text: string;
  readonly plain_sha256: string;
  readonly edited_at: number | null;
  readonly html: readonly FiledHtml[];
  readonly files: readonly FiledFile[];
}
/** The parts of a stage's proposal, or null for a stage that takes free text. */
export function stage_structure(
  workflow: WorkflowDefinition,
  stage_id: string,
): ProposalStructure | null {
  const stage = workflow.stages.find(({ id }) => id === stage_id);
  return (stage?.structure as ProposalStructure | undefined) ?? null;
}

/** Every filed text of a Ticket, without the HTML itself. */
export function read_filed_texts(sql: ReadSql, ticket_id: string): Map<string, FiledText> {
  const rows = <Row>(columns: string, table: string) =>
    Map.groupBy(
      sql.all<Row & { field: string }>(
        `SELECT field,path,${columns} FROM ${table} WHERE ticket_id=? ORDER BY field,path`,
        [ticket_id],
      ),
      (row) => row.field,
    );
  const texts = sql.all<Omit<FiledText, 'html' | 'files'> & { field: string }>(
    'SELECT field,filed_text AS text,plain_sha256,edited_at FROM ticket_filed_texts WHERE ticket_id=? ORDER BY field',
    [ticket_id],
  );
  if (!texts.length) return new Map();
  const html = rows<FiledHtml>('sha256,byte_count', 'ticket_filed_html');
  const files = rows<FiledFile>('stored_file_id,media_type,byte_count', 'ticket_filed_files');
  return new Map(
    texts.map(({ field, ...filed }) => [
      field,
      { ...filed, html: html.get(field) ?? [], files: files.get(field) ?? [] },
    ]),
  );
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** False when a release that does not know parts changed the proposal. Its plain text then counts. */
function is_current(ticket: Ticket, field: string, filed: FiledText): boolean {
  const { pending_proposal: pending } = ticket;
  const plain = pending?.field === field ? pending.body : ticket.field_values[field];
  return plain == null || sha256(plain) === filed.plain_sha256;
}

/** Names the filed text of a result with parts, so that a page can see each change of it. */
export function filed_text_sha256(sql: ReadSql, ticket_id: string, field: string): string | null {
  const filed = sql.get<{ text: string }>(
    'SELECT filed_text AS text FROM ticket_filed_texts WHERE ticket_id=? AND field=?',
    [ticket_id, field],
  );
  return filed ? sha256(filed.text) : null;
}

/** True when Panels holds the parts of a result: settled, waiting, or returned by Send back. */
export function has_current_filed_text(
  sql: ReadSql,
  ticket: Ticket,
  field = gating_field(ticket.workflow, ticket.stage),
): boolean {
  const filed = field && read_filed_texts(sql, ticket.id).get(field);
  return !!filed && is_current(ticket, field, filed);
}

const addresses = (ticket_id: string, filed: Pick<FiledText, 'html' | 'files'>) =>
  new Map([
    ...filed.html.map((h) => [h.path, filed_address(ticket_id, h.sha256, h.path)] as const),
    ...filed.files.map(
      (f) => [f.path, filed_address(ticket_id, f.stored_file_id, f.path)] as const,
    ),
  ]);
const size = (bytes: number) =>
  bytes < 1000
    ? `${bytes} bytes`
    : bytes < 1e6
      ? `${Math.round(bytes / 1000)} KB`
      : `${(bytes / 1e6).toFixed(1)} MB`;

interface FiledTextForAgents {
  readonly text: string;
  readonly edited_at: number | null;
  /** The address of each HTML part, by the name that prints it, for example `flats.2.demo`. */
  readonly html: Readonly<Record<string, string>>;
}
/** What an agent reads: the filed text, with links to the copies and one line for each HTML part. */
export function filed_texts_for_agents(
  sql: ReadSql,
  ticket: Ticket,
): { filed_texts?: Record<string, FiledTextForAgents> } {
  const result: Record<string, FiledTextForAgents> = {};
  for (const [field, filed] of read_filed_texts(sql, ticket.id)) {
    const stage = ticket.workflow.stages.find((s) => s.gating_field === field);
    const structure = stage && stage_structure(ticket.workflow, stage.id);
    if (!structure || !is_current(ticket, field, filed)) continue;
    const links = addresses(ticket.id, filed);
    const html: Record<string, string> = {};
    const text = agent_text(structure, filed.text, {
      link: (path) => links.get(path) ?? path,
      html_line(path, address) {
        html[address] = links.get(path) ?? path;
        const bytes = filed.html.find((h) => h.path === path)?.byte_count ?? 0;
        return `(HTML, ${size(bytes)}. Print it with panels ticket show ${ticket.id} ${field}.${address})`;
      },
    });
    result[field] = {
      text: open_text_links(ticket.id, text),
      edited_at: filed.edited_at,
      html,
    };
  }
  return Object.keys(result).length ? { filed_texts: result } : {};
}

/** The values of a filed text, with the address of each file in place of its path. */
function card_values(
  parts: readonly ProposalPart[],
  values: PartValues,
  o: {
    text: (value: string) => string;
    address: (path: string) => string;
    byte_count: (path: string) => number;
  },
): CardValues {
  const card_value = (part: ProposalPart, value: PartValue): CardValue => {
    if (is_items(part))
      return (value as readonly PartValues[]).map((item) => card_values(part.parts, item, o));
    if (part.kind === 'images')
      return (value as { caption: string; path: string }[]).map(({ caption, path }) => ({
        caption,
        address: o.address(path),
      }));
    if (part.kind === 'html') return { address: o.address(value as string) };
    if (part.kind === 'file') {
      const path = value as string;
      return { address: o.address(path), name: basename(path), byte_count: o.byte_count(path) };
    }
    return typeof value === 'string'
      ? o.text(value)
      : (value as string[][]).map((row) => row.map(o.text));
  };
  return Object.fromEntries(
    parts.flatMap((part) => {
      const value = values[part.id];
      return value === undefined ? [] : [[part.id, card_value(part, value)] as const];
    }),
  );
}
/**
 * What a card draws for a result with parts, and the text that a person edits. Null for free text,
 * and for a result that a release without parts changed: its plain text then counts.
 */
export function filed_card(
  sql: ReadSql,
  ticket: Ticket,
  field: string,
): { readonly card: ProposalCard; readonly editable_text: string } | null {
  const stage = ticket.workflow.stages.find((s) => s.gating_field === field);
  const structure = stage && stage_structure(ticket.workflow, stage.id);
  const filed = structure && read_filed_texts(sql, ticket.id).get(field);
  if (!filed || !is_current(ticket, field, filed)) return null;
  const links = addresses(ticket.id, filed);
  const sizes = new Map(filed.files.map((f) => [f.path, f.byte_count]));
  const design = (stage.design as StageDesign | undefined) ?? null;
  return {
    card: {
      structure,
      design: design && 'html' in design ? { html: design_address(design.html) } : design,
      values: card_values(structure, filed_values(structure, filed.text), {
        text: (value) => open_text_links(ticket.id, value),
        address: (path) => links.get(path) ?? '',
        byte_count: (path) => sizes.get(path) ?? 0,
      }),
      edited_at: filed.edited_at,
    },
    editable_text: editable_text(structure, filed.text),
  };
}

/**
 * Check a proposal with parts and keep it. Returns its plain text, which goes on as the proposal.
 * One refusal names everything that is wrong, and nothing is kept.
 */
export function keep_filed_text(
  tx: TransactionSql,
  o: {
    ticket_id: string;
    /** Null for a Ticket that is not complete yet. */
    ticket: Ticket | null;
    field: string;
    structure: ProposalStructure;
    body: string;
    /** Null when no file can come with this text. `no_files` then says what to do. */
    files: SentFiles | null;
    no_files: string;
    /** When a person edits the settled parts. */
    edited_at?: number;
    /** A command prints all parts each time, so an optional part that it leaves out is gone. */
    replaces_all?: boolean;
  },
): { plain: string; parts: FiledParts | null } {
  const last = read_filed_texts(tx, o.ticket_id).get(o.field) ?? null;
  const last_text =
    last && !o.replaces_all && (!o.ticket || is_current(o.ticket, o.field, last))
      ? last.text
      : null;
  const last_html = new Map(last?.html.map((h) => [h.path, h]));
  const last_files = new Map(last?.files.map((f) => [f.path, f]));
  const new_html = new Map<string, string>();
  const html_problem = (path: string) => {
    let html = new_html.get(path);
    const sent = o.files?.get(path);
    const bytes = html === undefined ? sent!.byte_count : Buffer.byteLength(html);
    if (bytes > HTML_PART_LIMIT_BYTES)
      return `${path} has ${Math.ceil(bytes / 1024)} KB. The limit is ${HTML_PART_LIMIT_BYTES / 1024} KB. Make the pictures inside it smaller.`;
    if (html === undefined) new_html.set(path, (html = sent!.text()));
    return /<[a-z!]/i.test(html) ? null : `${path} holds no HTML.`;
  };
  // The Worker named these files again, and they did not come. The old copy must not stand in.
  const did_not_come = new Set<string>();
  const filing = read_filing(o.structure, o.body, {
    last: last_text,
    edit: o.edited_at !== undefined,
    own_path(reference) {
      const local = local_reference(o.ticket_id, reference);
      const stored = filed_reference(local);
      const linked =
        last?.files.find((f) => f.stored_file_id === stored) ??
        last?.html.find((h) => h.sha256 === stored);
      if (linked) return linked.path;
      // The text of an edit names the files that the result has.
      if (o.edited_at === undefined && !o.files?.has(local)) did_not_come.add(local);
      return local;
    },
    take_html: (html) => html.forEach((value, path) => new_html.set(path, value)),
    find(path, kind) {
      const sent = o.files?.get(path);
      if (kind === 'html') {
        if (new_html.has(path) || sent) return html_problem(path);
        if (last_html.has(path) && !did_not_come.has(path)) return null;
      } else {
        const file = sent ?? (did_not_come.has(path) ? undefined : last_files.get(path));
        if (file)
          return kind === 'images' && !file.media_type.startsWith('image/')
            ? `${path} is not a picture that Panels can show. Use a PNG, JPEG, WebP or GIF file.`
            : null;
      }
      return o.files === null
        ? `${path} did not arrive. ${o.no_files}`
        : `${path} was not found. Save the ${kind === 'images' ? 'picture' : 'file'} in artifacts/ first.`;
    },
  });
  if (filing.refusal !== null) throw new PlannerError('validation', filing.refusal);
  const key = [o.ticket_id, o.field];
  // Not a REPLACE: that would remove the rows of the parts that stay. The last statement here
  // sets the fingerprint, because the plain text needs the IDs of the new files.
  tx.run(
    `INSERT INTO ticket_filed_texts(ticket_id,field,filed_text,plain_sha256,edited_at) VALUES(?,?,?,'',?)
     ON CONFLICT DO UPDATE SET filed_text=excluded.filed_text,edited_at=excluded.edited_at`,
    [...key, filing.text, o.edited_at ?? null],
  );
  const named = new Set(named_files(o.structure, filing.text));
  for (const [table, paths] of [
    ['ticket_filed_html', last_html.keys()],
    ['ticket_filed_files', last_files.keys()],
  ] as const)
    for (const path of paths)
      if (!named.has(path) || new_html.has(path) || o.files?.has(path))
        tx.run(`DELETE FROM ${table} WHERE ticket_id=? AND field=? AND path=?`, [...key, path]);
  for (const path of named) {
    const html = new_html.get(path);
    const sent = o.files?.get(path);
    if (html !== undefined)
      tx.run('INSERT INTO ticket_filed_html VALUES(?,?,?,?,?,?)', [
        ...key,
        path,
        sha256(html),
        Buffer.byteLength(html),
        html,
      ]);
    else if (sent) {
      const stored_file_id = 'f_' + randomUUID().replaceAll('-', '');
      sent.keep(stored_file_id, basename(path));
      tx.run('INSERT INTO ticket_filed_files VALUES(?,?,?,?,?,?)', [
        ...key,
        path,
        stored_file_id,
        sent.media_type,
        sent.byte_count,
      ]);
    }
  }
  const links = addresses(o.ticket_id, read_filed_texts(tx, o.ticket_id).get(o.field)!);
  const plain = open_text_links(
    o.ticket_id,
    plain_text(o.structure, filing.values, (path) => links.get(path)!),
  );
  tx.run('UPDATE ticket_filed_texts SET plain_sha256=? WHERE ticket_id=? AND field=?', [
    sha256(plain),
    ...key,
  ]);
  return { plain, parts: filing.parts };
}
