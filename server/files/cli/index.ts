/** `panels file get`: copy a served file, with the files that its page needs, to this machine. */
import { mkdir, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CommandHandler, Invocation } from '../../cli/contracts.ts';
import { CliFailure } from '../../cli/errors.ts';
import { emit, fail_validation, send } from '../../cli/http.ts';
import { is_record } from '../../core/records.ts';
import { is_os_error } from '../../core/system_errors.ts';
import { RETENTION_SECONDS } from '../../ticket_workspaces/contracts.ts';
import type { FilePart, MissingTicketFile } from '../contracts.ts';
import { address_names, file_address, page_references } from './links.ts';

export const run_file_command: CommandHandler = async (inv) => {
  const link: string = inv.values.link;
  const address = file_address(link);
  if (address === null)
    refuse(
      inv,
      `Regular Staff does not serve a file at ${link}`,
      `A link starts with /files/tickets/, /files/managers/ or /files/chief/ and names a file. ${ask_for_copy(inv)}`,
    );
  // A new folder for each copy. The agent's temporary folder goes when its process ends.
  const root = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-file-'));
  let path: string;
  try {
    path = await copy(inv, address, root);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    explain(inv, address, error);
  }
  const files: string[] = [];
  const not_copied: { link: string; reason: string }[] = [];
  const seen = new Set([address]);
  const pages = [{ address, path }];
  for (let page = pages.pop(); page; page = pages.pop()) {
    if (!/\.(?:html?|css)$/i.test(page.address)) continue;
    for (const needed of page_references(page.address, await readFile(page.path, 'utf8'))) {
      if (needed.address === null) {
        not_copied.push({ link: needed.link, reason: "outside the folder of the page's owner" });
        continue;
      }
      if (seen.has(needed.address)) continue;
      seen.add(needed.address);
      try {
        const copied = await copy(inv, needed.address, root);
        files.push(copied);
        pages.push({ address: needed.address, path: copied });
      } catch (error) {
        const reason = page_file_failure(error);
        if (reason === null) throw error;
        not_copied.push({ link: needed.link, reason });
      }
    }
  }
  return emit(
    { path, files, not_copied },
    inv.values.as_json,
    [
      path,
      ...(files.length ? [`Files that the page needs, copied beside it: ${files.length}`] : []),
      ...not_copied.map((file) => `Not copied: ${file.link} (${file.reason})`),
    ].join('\n'),
  );
};
/** The copy keeps the folders of the address, so links between files still work. */
async function copy(inv: Invocation, address: string, root: string): Promise<string> {
  let part = await read_part(inv, address, 0);
  const { size, version } = part;
  const path = join(root, ...address_names(address));
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, 'wx', 0o600);
  try {
    for (let written = 0; ; part = await read_part(inv, address, written)) {
      const bytes = Buffer.from(part.base64, 'base64');
      if (part.version !== version || (written < size && !bytes.length))
        refuse(inv, `${address} changed during the copy`, 'Run the command again.');
      await file.writeFile(bytes);
      written += bytes.length;
      if (written >= size) return path;
    }
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}
async function read_part(inv: Invocation, address: string, start: number): Promise<FilePart> {
  const part = await send(inv, 'GET', address, { params: { part: String(start) } });
  if (is_record(part) && typeof part.base64 === 'string') return part as unknown as FilePart;
  return refuse(
    inv,
    'The Regular Staff home cannot send this file yet',
    'Ask The Boss to update the home.',
  );
}
/** Why one file of a page is missing, or null when the whole copy must stop. */
function page_file_failure(error: unknown): string | null {
  if (error instanceof CliFailure) {
    if (error.refusal?.code === 'not_found') return 'no file at this link';
    if (error.refusal?.code === 'agent_forbidden') return 'you have no access';
  }
  // Two names can be one name on this disk, as `A.png` and `a.png` are on a Mac.
  if (is_os_error(error) && error.code === 'EEXIST')
    return 'this disk already has a file with this name';
  return null;
}
function explain(inv: Invocation, address: string, error: unknown): never {
  if (!(error instanceof CliFailure)) throw error;
  if (error.refusal?.code === 'agent_forbidden')
    refuse(
      inv,
      `You have no access to ${address}`,
      `A Worker can open only the artifacts/ files of its own Manager. ${ask_for_copy(inv)}`,
    );
  if (error.refusal?.code !== 'not_found') throw error;
  const { ticket } = (error.refusal.detail ?? {}) as Partial<MissingTicketFile>;
  if (ticket === null)
    refuse(
      inv,
      `${address} is gone, because its Ticket was deleted or never existed`,
      ask_for_copy(inv),
    );
  if (ticket?.done_at != null && ticket.done_at + RETENTION_SECONDS <= Date.now() / 1000)
    refuse(
      inv,
      `${address} is gone. The Ticket "${ticket.title}" ended on ${new Date(ticket.done_at * 1000).toISOString().slice(0, 10)}, and Regular Staff clears the files of a Ticket seven days after it ends`,
      ask_for_copy(inv),
    );
  return refuse(
    inv,
    `No file exists at ${address}`,
    `Check the name. The link must name a file, not a folder. A new file from another machine can take a minute to arrive. ${ask_for_copy(inv)}`,
  );
}
function ask_for_copy(inv: Invocation): string {
  const ticket = inv.environment.PLAN_TICKET_ID?.trim();
  const recipient = ticket ? `--ticket ${ticket}` : '--ticket or --manager with your ID';
  return `Ask the agent that named the file, or your supervisor, to attach it: panels send-message ${recipient} --file PATH`;
}
function refuse(inv: Invocation, what: string, help: string): never {
  return fail_validation(inv, what, { no_route: help, detail: { help } });
}
