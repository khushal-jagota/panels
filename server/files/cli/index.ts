import { CLI_COMMAND } from '../../cli/command_name.ts';
/** `staff file get`: copy a served file, with the files that its page needs, to this machine. */
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { CliFailure } from '../../cli/errors.ts';
import { emit, fail_validation, send } from '../../cli/http.ts';
import { open_new_file } from '../../cli/temporary_file.ts';
import { numeric_value } from '../../core/http/numeric_json.ts';
import { is_record } from '../../core/records.ts';
import { RETENTION_SECONDS } from '../../ticket_workspaces/contracts.ts';
import { FILE_PART_QUERY, type FilePart, type MissingTicketFile } from '../contracts.ts';
import { address_names, file_address, page_references, type PageReference } from './links.ts';

/** One command copies at most this much, because a page chooses what it names. */
const COPY_LIMITS = {
  files: 500,
  bytes: 1024 * 1024 * 1024,
  /** A larger page is copied, but not searched for the files that it needs. */
  page_bytes: 16 * 1024 * 1024,
};
const LISTED_FAILURES = 100;

/** A file that was not copied, with the reason in words. */
class NotCopied extends Error {
  readonly help: string;
  constructor(reason: string, help: string) {
    super(reason);
    this.help = help;
  }
}

export async function run_file_command(
  inv: Invocation,
  limits: typeof COPY_LIMITS = COPY_LIMITS,
): Promise<CommandResult> {
  const link: string = inv.values.link;
  const address = file_address(link);
  if (address === null)
    refuse(
      inv,
      `Regular Staff does not serve a file at ${link}`,
      `A link starts with /files/tickets/, /files/managers/ or /files/chief/ and names a file. ${ask_for_copy(inv)}`,
    );
  // A new folder for each copy. The agent's temporary folder goes when its process ends.
  let root: string | undefined;
  let named: Copied;
  try {
    root = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-file-'));
    named = await copy_served_file(inv, address, root, limits.bytes);
  } catch (error) {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
    return explain(inv, address, error);
  }
  const files: string[] = [];
  const not_copied: { link: string; reason: string }[] = [];
  let not_copied_count = 0;
  const skip = (name: string, reason: string) => {
    not_copied_count += 1;
    if (not_copied.length < LISTED_FAILURES)
      not_copied.push({ link: printable(name), reason: printable(reason) });
  };
  let bytes = named.size;
  let home_away = false;
  const seen = new Set([address]);
  const pages = [named];
  for (let page = pages.shift(); page; page = pages.shift()) {
    if (!/\.(?:html?|css)$/i.test(page.address)) continue;
    const page_name = address_names(page.address).at(-1)!;
    if (page.size > limits.page_bytes) {
      skip(`files that ${page_name} names`, 'the page is too large to search');
      continue;
    }
    let references: PageReference[];
    try {
      references = page_references(page.address, await readFile(page.path, 'utf8'));
    } catch (error) {
      skip(`files that ${page_name} names`, failure_reason(error));
      continue;
    }
    for (const needed of references) {
      if (needed.address === null) skip(needed.link, needed.reason);
      else if (seen.has(needed.address)) continue;
      else if (home_away) skip(needed.link, HOME_AWAY);
      else if (seen.size >= limits.files)
        skip(needed.link, `one copy holds at most ${limits.files} files`);
      else {
        seen.add(needed.address);
        try {
          const copied = await copy_served_file(inv, needed.address, root, limits.bytes - bytes);
          bytes += copied.size;
          files.push(copied.path);
          pages.push(copied);
        } catch (error) {
          // The page itself is good, so one file that fails does not lose it.
          home_away = is_home_away(error);
          skip(needed.link, failure_reason(error));
        }
      }
    }
  }
  const unlisted = not_copied_count - not_copied.length;
  return emit(
    { path: named.path, files, not_copied, not_copied_count },
    inv.values.as_json,
    [
      named.path,
      ...(files.length ? [`Files that the page needs, copied beside it: ${files.length}`] : []),
      ...not_copied.map((file) => `Not copied: ${file.link} (${file.reason})`),
      ...(unlisted ? [`Not copied: ${unlisted} more`] : []),
    ].join('\n'),
  );
}
interface Copied {
  readonly address: string;
  readonly path: string;
  readonly size: number;
}
/** A served file, for a command that prints or draws it. */
export async function read_served_file(inv: Invocation, address: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (let size = 0; ;) {
    const part = await read_part(inv, address, size);
    const bytes = Buffer.from(part.base64, 'base64');
    parts.push(bytes);
    size += bytes.length;
    if (!bytes.length || size >= part.size) return Buffer.concat(parts);
  }
}
/** The copy keeps the folders of the address, so links between files still work. */
export async function copy_served_file(
  inv: Invocation,
  address: string,
  root: string,
  room: number,
): Promise<Copied> {
  const first = await read_part(inv, address, 0);
  if (first.size > room)
    throw new NotCopied(
      'it does not fit in the size limit of one copy',
      `Ask the agent that named the file for a smaller one.`,
    );
  const path = join(root, ...address_names(address));
  await mkdir(dirname(path), { recursive: true });
  const real_folder = join(await realpath(dirname(root)), relative(dirname(root), dirname(path)));
  const file = await open_new_file(path, real_folder);
  try {
    let written = 0;
    for (let part = first; ; part = await read_part(inv, address, written)) {
      const bytes = Buffer.from(part.base64, 'base64');
      if (part.version !== first.version || (!bytes.length && written < first.size))
        throw new NotCopied('it changed during the copy', 'Run the command again.');
      await file.writeFile(bytes);
      written += bytes.length;
      if (written >= first.size) return { address, path, size: first.size };
    }
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}
async function read_part(inv: Invocation, address: string, start: number): Promise<FilePart> {
  const part = await send(inv, 'GET', address, {
    params: { [FILE_PART_QUERY]: String(start) },
  });
  const size = is_record(part) ? numeric_value(part.size) : undefined;
  if (is_record(part) && typeof part.base64 === 'string' && size !== undefined)
    return { base64: part.base64, size, version: String(part.version) };
  throw new NotCopied(
    'the Regular Staff home cannot send files yet',
    'Ask The Boss to update the home.',
  );
}
/** Other refusals, such as a conversation that was replaced, keep their own message. */
function manager_file_refused({ refusal }: CliFailure): boolean {
  return (
    refusal?.code === 'agent_forbidden' &&
    is_record(refusal.detail) &&
    refusal.detail.target_kind === 'manager'
  );
}
const HOME_AWAY = 'the Regular Staff home did not answer';
/** Then each more file would wait for the whole time limit. */
function is_home_away(error: unknown): boolean {
  return (
    error instanceof CliFailure &&
    (error.refusal === undefined || error.refusal.code === 'connection')
  );
}
/** Why one file of a page is missing. */
function failure_reason(error: unknown): string {
  if (error instanceof CliFailure) {
    if (is_home_away(error)) return HOME_AWAY;
    if (error.refusal?.code === 'not_found') return 'no file at this link';
    if (manager_file_refused(error)) return 'you have no access';
    return `the Regular Staff home refused it: ${error.refusal?.message}`;
  }
  // Two names can be one name on this disk, as `A.png` and `a.png` are on a Mac.
  if ((error as NodeJS.ErrnoException).code === 'EEXIST')
    return 'this disk already has a file with this name';
  return error instanceof Error ? error.message : String(error);
}
/** A page wrote this text. It must not look like lines of this command or flood its reader. */
function printable(text: string): string {
  const escaped = text
    .slice(0, 200)
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
  return escaped.length > 160 || text.length > 200 ? escaped.slice(0, 160) + '…' : escaped;
}
function explain(inv: Invocation, address: string, error: unknown): never {
  if (error instanceof NotCopied)
    refuse(inv, `Could not copy ${address}: ${error.message}`, error.help);
  if (!(error instanceof CliFailure))
    return refuse(
      inv,
      `Could not save ${address}: ${failure_reason(error)}`,
      `Check the free space and the temporary folder of this machine, then run the command again.`,
    );
  if (manager_file_refused(error))
    refuse(
      inv,
      `You have no access to ${address}`,
      `The files of a Manager open for that Manager. Its own Workers can also open the files in its artifacts/ folder. ${ask_for_copy(inv)}`,
    );
  if (error.refusal?.code !== 'not_found') throw error;
  const { ticket } = (error.refusal.detail ?? {}) as Partial<MissingTicketFile>;
  if (ticket === null)
    refuse(
      inv,
      `${address} is gone, because its Ticket was deleted or never existed`,
      ask_for_copy(inv),
    );
  const done_at = numeric_value(ticket?.done_at);
  if (ticket && done_at !== undefined && done_at + RETENTION_SECONDS <= Date.now() / 1000)
    refuse(
      inv,
      `${address} is gone. The Ticket "${printable(ticket.title)}" ended on ${new Date(done_at * 1000).toISOString().slice(0, 10)}, and Regular Staff clears the files of a Ticket seven days after it ends`,
      ask_for_copy(inv),
    );
  return refuse(
    inv,
    `No file exists at ${address}`,
    `Check the name. The link must name a file, not a folder. A new file from another machine can take a minute to arrive. ${ask_for_copy(inv)}`,
  );
}
function ask_for_copy(inv: Invocation): string {
  const ticket = inv.environment.REGULAR_STAFF_TICKET_ID?.trim();
  const manager = inv.environment.REGULAR_STAFF_MANAGER_ID?.trim();
  const recipient = ticket
    ? `--ticket ${ticket}`
    : manager
      ? `--manager ${manager}`
      : '--ticket or --manager with your ID';
  return `Ask the agent that named the file, or your supervisor, to attach it: ${CLI_COMMAND} send-message ${recipient} --file PATH`;
}
function refuse(inv: Invocation, what: string, help: string): never {
  return fail_validation(inv, what, { no_route: help, detail: { help } });
}
