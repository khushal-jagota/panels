import MarkdownIt, { type Token } from 'markdown-it';
import { canonical_origin, managed_href, managed_target_path } from './managed_href.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { TicketChange } from '../../tickets/core/apply.ts';
const parser = new MarkdownIt({ html: true, linkify: true })
  .enable('table')
  .enable('strikethrough');
export function* markdown_hrefs(source: string): Generator<string> {
  function* walk(tokens: Token[]): Generator<string> {
    for (const token of tokens) {
      const attr = token.type === 'link_open' ? 'href' : token.type === 'image' ? 'src' : null;
      const href = attr ? token.attrGet(attr) : null;
      if (href) yield String(href);
      if (token.children) yield* walk(token.children);
    }
  }
  yield* walk(parser.parse(source, {}));
}
export function observe_ticket_artifact_links(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id, before, after } of change.tickets) {
    if (after === null) continue;
    if (before === null) {
      tx.run(
        'INSERT OR IGNORE INTO ticket_artifact_link_dirty SELECT ?,j.key FROM json_each(?) j',
        [ticket_id, after.field_values],
      );
      tx.run("INSERT OR IGNORE INTO ticket_artifact_link_dirty VALUES(?,'@proposal')", [ticket_id]);
      continue;
    }
    if (before.field_values !== after.field_values) {
      tx.run(
        "INSERT OR IGNORE INTO ticket_artifact_link_dirty SELECT ?,j.key FROM json_each(?) j WHERE json_extract(?,'$.' || json_quote(j.key)) IS NOT j.value",
        [ticket_id, after.field_values, before.field_values],
      );
      tx.run(
        "INSERT OR IGNORE INTO ticket_artifact_link_dirty SELECT ?,j.key FROM json_each(?) j WHERE json_type(?,'$.' || json_quote(j.key)) IS NULL",
        [ticket_id, before.field_values, after.field_values],
      );
    }
    if (before.pending_proposal !== after.pending_proposal)
      tx.run("INSERT OR IGNORE INTO ticket_artifact_link_dirty VALUES(?,'@proposal')", [ticket_id]);
  }
}
export function finalize(sql: TransactionSql): void {
  if (!sql.get("SELECT 1 FROM sqlite_master WHERE name='ticket_artifact_link_dirty'")) return;
  while (true) {
    const rows = sql.all<{ ticket_id: string; field_id: string }>(
      'SELECT ticket_id,field_id FROM ticket_artifact_link_dirty LIMIT 64',
    );
    if (!rows.length) return;
    for (const { ticket_id, field_id } of rows) {
      const row = sql.get<{ body: string | null }>(
        field_id === '@proposal'
          ? "SELECT json_extract(pending_proposal,'$.body') AS body FROM tickets WHERE id=?"
          : 'SELECT json_extract(field_values,?) AS body FROM tickets WHERE id=?',
        field_id === '@proposal' ? [ticket_id] : ['$.' + JSON.stringify(field_id), ticket_id],
      );
      const values: {
        href: string;
        target: string;
        origin: string | null;
        stem: string;
        parent: string;
        kind: string;
      }[] = [];
      if (row?.body)
        for (const href of markdown_hrefs(row.body)) {
          try {
            const origin = canonical_origin(href);
            const target = managed_href(href, origin ?? 'http://planner.local');
            if (!target) continue;
            const path = managed_target_path(target);
            const parts = path.split('/');
            const file = parts.at(-1)!;
            const dot = file.lastIndexOf('.');
            values.push({
              href,
              target,
              origin,
              stem: dot > 0 ? file.slice(0, dot) : file,
              parent: parts.at(-2) ?? '',
              kind: dot > 0 ? file.slice(dot + 1) : 'file',
            });
          } catch {
            continue;
          }
        }
      const previous = sql.all(
        'SELECT href,target,origin,stem,parent,kind FROM ticket_artifact_links WHERE ticket_id=? AND field_id=? ORDER BY ordinal',
        [ticket_id, field_id],
      );
      if (JSON.stringify(previous) !== JSON.stringify(values)) {
        sql.run('DELETE FROM ticket_artifact_links WHERE ticket_id=? AND field_id=?', [
          ticket_id,
          field_id,
        ]);
        values.forEach((v, i) =>
          sql.run('INSERT INTO ticket_artifact_links VALUES (?,?,?,?,?,?,?,?,?)', [
            ticket_id,
            field_id,
            i,
            v.href,
            v.target,
            v.origin,
            v.stem,
            v.parent,
            v.kind,
          ]),
        );
        sql.run(
          "INSERT INTO resource_source_versions VALUES ('ticket-artifact-links',?,1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1",
          [ticket_id],
        );
      }
      sql.run('DELETE FROM ticket_artifact_link_dirty WHERE ticket_id=? AND field_id=?', [
        ticket_id,
        field_id,
      ]);
    }
  }
}
