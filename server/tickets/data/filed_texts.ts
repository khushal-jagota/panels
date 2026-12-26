/** The text that a Worker filed for a stage, and what Panels keeps beside it. */
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import { draft_words, take_draft } from '../../draft_proposals/filing.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { agent_of, keep_writers } from '../../files/page_writers.ts';
import type { SentFiles, Ticket } from '../contracts.ts';
import {
  design_address,
  filed_address,
  filed_reference,
  local_reference,
  open_text_links,
} from '../logic/proposal_parts/addresses.ts';
import { move_links } from '../logic/proposal_parts/linked_files.ts';
import { card_values } from '../logic/proposal_parts/card.ts';
import { is_html, LONG_TEXT, shown_kind } from '../logic/proposal_parts/content.ts';
import {
  is_draft,
  design_of,
  is_one_text,
  shape_of,
  worker_designs,
  type FiledFile,
  type FiledHtml,
  type FiledParts,
  type ProposalCard,
  type ProposalStructure,
} from '../logic/proposal_parts/contracts.ts';
import {
  agent_text,
  editable_text,
  filed_values,
  named_files,
  read_filing,
} from '../logic/proposal_parts/filing.ts';
import { parts_not_drawn } from '../logic/proposal_parts/settings.ts';
import { gating_field } from '../logic/rules/stages.ts';
import { plain_text } from '../logic/proposal_parts/plain_text.ts';
import { read_stage_design } from '../../worker_types/stage_designs.ts';
import type { StageDefinition, WorkflowDefinition } from '../../worker_types/contracts.ts';

export interface FiledText {
  readonly text: string;
  readonly plain_sha256: string;
  readonly edited_at: number | null;
  readonly html: readonly FiledHtml[];
  readonly files: readonly FiledFile[];
}
export const stage_of_field = (workflow: WorkflowDefinition, field: string) =>
  workflow.stages.find((stage) => stage.gating_field === field);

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

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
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

/** True when Panels holds parts that can change one by one: settled, waiting, or sent back. */
export function has_current_filed_text(
  sql: ReadSql,
  ticket: Ticket,
  field = gating_field(ticket.workflow, ticket.stage),
): boolean {
  const filed = field && read_filed_texts(sql, ticket.id).get(field);
  const stage = field && stage_of_field(ticket.workflow, field);
  return !!stage && !is_one_text(shape_of(stage)) && !!filed && is_current(ticket, field, filed);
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

/** After a send back, a link in the old text opens the copy. */
const text_links = (ticket: Ticket, field: string, text: string) =>
  open_text_links(
    ticket.id,
    move_links(
      ticket.id,
      text,
      new Map(Object.entries(ticket.field_approvals[field]?.sent_back?.copies ?? {})),
    ),
  );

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
    const stage = stage_of_field(ticket.workflow, field);
    // One text reads the same in the Ticket.
    if (!stage || is_one_text(shape_of(stage)) || !is_current(ticket, field, filed)) continue;
    const structure = shape_of(stage);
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
      text: text_links(
        ticket,
        field,
        is_draft(stage) ? text.slice(0, -36) + draft_words(sql, ticket.id, field) : text,
      ),
      edited_at: filed.edited_at,
      html,
    };
  }
  return Object.keys(result).length ? { filed_texts: result } : {};
}

/**
 * What a card draws for a result, and the text that a person edits. Null when the Ticket itself has
 * all of it: one text in the standard look, or a result that a release without parts changed.
 */
export function filed_card(
  sql: ReadSql,
  ticket: Ticket,
  field: string,
): { readonly card: ProposalCard; readonly editable_text: string } | null {
  const stage = stage_of_field(ticket.workflow, field);
  const design = stage ? design_of(stage) : null;
  if (!stage || (!stage.structure && !design)) return null;
  const structure = shape_of(stage);
  if (is_one_text(structure) && !design) return null;
  const filed = read_filed_texts(sql, ticket.id).get(field);
  if (!filed || !is_current(ticket, field, filed)) return null;
  const links = addresses(ticket.id, filed);
  const sizes = new Map(filed.files.map((f) => [f.path, f.byte_count]));
  const values = filed_values(structure, filed.text);
  const message = is_draft(stage) ? structure.at(-1)! : null;
  return {
    card: {
      // The web draws the message itself. The phone shows its words.
      structure: message ? [...structure.slice(0, -1), { ...message, kind: 'text' }] : structure,
      design: design && 'html' in design ? { html: design_address(design.html) } : design,
      values: card_values(
        structure,
        message ? { ...values, [message.id]: draft_words(sql, ticket.id, field) } : values,
        {
          text: (value) => text_links(ticket, field, value),
          address: (path) => links.get(path) ?? '',
          byte_count: (path) => sizes.get(path) ?? 0,
        },
      ),
      edited_at: filed.edited_at,
    },
    editable_text: editable_text(structure, filed.text),
  };
}

export interface LivePage {
  readonly address: string;
  readonly byte_count: number;
}
/** The HTML that shows live in a result. The iPhone app loads the small pages first. */
export function live_pages(sql: ReadSql, ticket_id: string, field: string, plain: string) {
  if (!plain.includes(`/files/tickets/${ticket_id}/filed/`)) return [];
  const filed = read_filed_texts(sql, ticket_id).get(field);
  const pages: LivePage[] = [
    ...(filed?.html ?? []).map((h) => ({ ...h, id: h.sha256 })),
    ...(filed?.files ?? []).map((f) => ({ ...f, id: f.stored_file_id })),
  ]
    .filter(({ path }) => shown_kind(path) === 'HTML')
    .map(({ id, path, byte_count }) => ({
      address: filed_address(ticket_id, id, path),
      byte_count,
    }));
  return pages.filter(({ address }) => plain.includes(address));
}

/**
 * Check a proposal and keep what it names. Returns its plain text, which goes on as the proposal.
 * One refusal names everything that is wrong, and nothing is kept. One text of words alone needs
 * nothing beside the Ticket.
 */
export function keep_filed_text(
  tx: TransactionSql,
  o: {
    ticket_id: string;
    /** Null for a Ticket that is not complete yet. */
    ticket: Ticket | null;
    stage: StageDefinition;
    body: string;
    /** Null when no file can come with this text. `no_files` then says what to do. */
    files: SentFiles | null;
    no_files: string;
    /** Who files this text. */
    principal: Principal;
    /** When a person edits the settled result. */
    edited_at?: number;
    /** A command prints all parts each time, so an optional part that it leaves out is gone. */
    replaces_all?: boolean;
  },
): { plain: string; parts: FiledParts | null } {
  const body = o.files?.get(LONG_TEXT)?.text() ?? o.body;
  // The output of a command is a log, not a page.
  if (o.stage.ownership_mode === 'command' && !o.stage.structure)
    return { plain: body, parts: null };
  const field = o.stage.gating_field!;
  const structure = shape_of(o.stage);
  const last = o.ticket && (read_filed_texts(tx, o.ticket_id).get(field) ?? null);
  const last_text =
    last && !o.replaces_all && is_current(o.ticket!, field, last) ? last.text : null;
  const last_html = new Map(last?.html.map((h) => [h.path, h]));
  const last_files = new Map(last?.files.map((f) => [f.path, f]));
  const is_kept = (path: string) => last_files.has(path) || last_html.has(path);
  // A kept copy of an earlier round never changes, so it comes one time.
  const sent_file = (path: string) =>
    filed_reference(path) && is_kept(path) ? undefined : (o.files?.get(path) ?? undefined);
  const named = new Set<string>();
  const new_html = new Map<string, string>();
  const html_problem = (path: string) => {
    let html = new_html.get(path);
    const sent = sent_file(path);
    if (html === undefined) new_html.set(path, (html = sent!.text()));
    return is_html(html) ? null : `${path} holds no HTML.`;
  };
  // The Worker named these files again, and they did not come. The old copy must not stand in.
  const did_not_come = new Set<string>();
  const filing = read_filing(structure, body, {
    last: last_text,
    edit: o.edited_at !== undefined,
    change: {
      html(html, name) {
        let path = name;
        // A page of the last text that this one names again keeps its name.
        while (is_kept(path)) path = `_${path}`;
        new_html.set(path, html);
        named.add(path);
        return path;
      },
      file(reference, part) {
        const local = local_reference(o.ticket_id, reference);
        const stored = filed_reference(local);
        const linked =
          last?.files.find((f) => f.stored_file_id === stored) ??
          last?.html.find((h) => h.sha256 === stored);
        // Another file with the same name can come beside the copy.
        const path = linked && !o.files?.get(linked.path) ? linked.path : local;
        // The text of an edit names the files that the result has.
        const comes =
          !!linked || !!o.files?.get(path) || (o.edited_at !== undefined && is_kept(path));
        if (part.kind === 'anything') {
          // A link to a copy of another round still opens it.
          if (!shown_kind(path) || (stored && !linked)) return null;
          // An older command does not send each file, and a picture of another site stays there.
          if (!comes && o.files?.get(path) !== null) return null;
          if (linked && 'sha256' in linked && path === local)
            new_html.set(path, o.files!.get(path)!.text());
        }
        if (!comes && o.edited_at === undefined) did_not_come.add(path);
        named.add(path);
        return path;
      },
    },
    find(path, kind) {
      const sent = sent_file(path);
      if (kind === 'html') {
        if (new_html.has(path) || sent) return html_problem(path);
        if (last_html.has(path) && !did_not_come.has(path)) return null;
      } else {
        const file =
          sent ??
          (did_not_come.has(path) ? undefined : (last_files.get(path) ?? last_html.get(path)));
        if (file)
          return kind === 'images' &&
            !('media_type' in file && file.media_type.startsWith('image/'))
            ? `${path} is not a picture that Regular Staff can show. Use a PNG, JPEG, WebP or GIF file.`
            : null;
      }
      return o.files === null
        ? `${path} did not arrive. ${o.no_files}`
        : `${path} was not found. Save the ${kind === 'images' ? 'picture' : 'file'} in artifacts/ first.`;
    },
  });
  if (filing.refusal !== null) throw new PlannerError('validation', filing.refusal);
  const design = worker_designs(o.stage) ? design_of(o.stage) : null;
  const html = design && 'html' in design ? read_stage_design(tx, design.html) : null;
  const not_drawn = html === null ? [] : parts_not_drawn(html, structure, filing.values);
  if (not_drawn.length)
    throw new PlannerError(
      'validation',
      `Not filed. Your design does not show ${not_drawn.join(', ')}, so the Reviewer would not see it. A mark in a comment, or in a section that this proposal does not show, does not count. Correct the HTML, or leave the part out of the text.`,
    );
  const key = [o.ticket_id, field];
  const message = is_draft(o.stage) ? structure.at(-1)! : null;
  const words =
    message &&
    take_draft(tx, {
      ...{ ticket_id: o.ticket_id, field },
      text: filing.values[message.id] as string,
    });
  if (is_one_text(structure) && !message && !design_of(o.stage) && !named.size) {
    if (last) tx.run('DELETE FROM ticket_filed_texts WHERE ticket_id=? AND field=?', key);
    return { plain: open_text_links(o.ticket_id, filing.text), parts: null };
  }
  // Not a REPLACE: that would remove the rows of the parts that stay. The last statement here
  // sets the fingerprint, because the plain text needs the IDs of the new files.
  tx.run(
    `INSERT INTO ticket_filed_texts(ticket_id,field,filed_text,plain_sha256,edited_at) VALUES(?,?,?,'',?)
     ON CONFLICT DO UPDATE SET filed_text=excluded.filed_text,edited_at=excluded.edited_at`,
    [...key, message ? filing.text.trimEnd() : filing.text, o.edited_at ?? null],
  );
  const stays = new Set(filing.parts?.kept);
  for (const path of named_files(
    structure.filter(({ id }) => stays.has(id)),
    stays.size ? filing.text : '',
  ))
    named.add(path);
  for (const [table, paths] of [
    ['ticket_filed_html', last_html.keys()],
    ['ticket_filed_files', last_files.keys()],
  ] as const)
    for (const path of paths)
      if (!named.has(path) || new_html.has(path) || sent_file(path))
        tx.run(`DELETE FROM ${table} WHERE ticket_id=? AND field=? AND path=?`, [...key, path]);
  for (const path of named) {
    const html = new_html.get(path);
    const sent = sent_file(path);
    const keep = (content_id: string, byte_count: number) =>
      keep_writers(tx, { kind: 'ticket', id: o.ticket_id }, content_id, byte_count, [
        ...agent_of(o.principal),
        ...(sent?.writers() ?? []),
      ]);
    if (html !== undefined) {
      keep(sha256(html), Buffer.byteLength(html));
      tx.run('INSERT INTO ticket_filed_html VALUES(?,?,?,?,?,?)', [
        ...key,
        path,
        sha256(html),
        Buffer.byteLength(html),
        html,
      ]);
    } else if (sent) {
      const stored_file_id = 'f_' + randomUUID().replaceAll('-', '');
      keep(stored_file_id, sent.byte_count);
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
  const links = addresses(o.ticket_id, read_filed_texts(tx, o.ticket_id).get(field)!);
  const plain = open_text_links(
    o.ticket_id,
    plain_text(
      structure,
      message ? { ...filing.values, [message.id]: words! } : filing.values,
      (path) => links.get(path)!,
    ),
  );
  tx.run('UPDATE ticket_filed_texts SET plain_sha256=? WHERE ticket_id=? AND field=?', [
    sha256(plain),
    ...key,
  ]);
  return { plain, parts: filing.parts };
}
