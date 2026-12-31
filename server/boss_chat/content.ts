/** What an agent wrote as words, files and links. Live HTML runs only in the app. */
import { extname } from 'node:path';
import {
  MessageText,
  message_content_text,
  type MessageContent,
} from '../conversation/message_content.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { OWNER } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { read_file_for_agent } from '../files/agent_file.ts';
import { whole_reference, open_text_links } from '../tickets/logic/proposal_parts/addresses.ts';
import { map_content, shown_kind } from '../tickets/logic/proposal_parts/content.ts';
import { without_part_marks } from '../tickets/logic/proposal_parts/plain_text.ts';
import { FileNotLoaded, type PlaceFile } from './place.ts';

interface Home {
  readonly database: Database;
  readonly db_path: string;
}
const IMAGE = /!\[((?:\\.|[^\]\\])*)\]\(\s*<?([^)\s>]+)>?[^)\n]*\)/g;

export interface Content {
  readonly text: string;
  readonly files: PlaceFile[];
  /** It has HTML that runs in the app. */
  readonly live: boolean;
}
/** The text of a Ticket can name a file as `artifacts/plan.html`. */
export function proposal_content(home: Home, ticket_id: string, body: string): Promise<Content> {
  return text_content(home, open_text_links(ticket_id, without_part_marks(ticket_id, body)), (at) =>
    whole_reference(ticket_id, at),
  );
}
/** A message of an agent. Its pictures and files go out as files. */
export async function message_content(
  { database, db_path, origin }: Home & { origin: string | null },
  conversation_id: string,
  content: MessageContent,
): Promise<Content> {
  const attached = stored_files(db_path, conversation_id, content);
  const names = new Set(attached.map(({ name }) => name));
  const written = message_content_text(content).trim();
  const { text, files, live } = await text_content({ database, db_path }, written, (at) => at);
  return {
    // A link with the name of a file opens that file in the app.
    text: text.replace(
      /(?<!!)\[([^\]\n]+)\]\(<?([^)\s>]+)>?\)/g,
      (whole, label: string, at: string) =>
        names.has(decoded(at)) ? `${label} (${decoded(at)})` : whole,
    ),
    files: [...attached, ...files],
    live,
  };
}
const decoded = (address: string): string => {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
};
export function stored_files(
  db_path: string,
  conversation_id: string,
  content: MessageContent,
): PlaceFile[] {
  const files = new ConversationMessageFiles(db_path);
  return content.flatMap((piece) => {
    if (piece instanceof MessageText) return [];
    const name = piece.file_name ?? `picture.${piece.media_type.replace(/^.*\//, '')}`;
    return {
      name,
      async load() {
        const bytes = await files
          .read(conversation_id, piece.stored_file_id)
          .catch((cause: unknown) => {
            throw new FileNotLoaded(`“${name}” is not there any more.`, { cause });
          });
        return { byte_count: bytes.length, bytes: one(bytes) };
      },
    };
  });
}

/** Live HTML becomes its words and a link to the app. */
async function text_content(
  home: Home,
  body: string,
  whole: (address: string) => string,
): Promise<Content> {
  const files: PlaceFile[] = [];
  const pages = new Map<string, string>();
  const html_text = (html: string): string => {
    for (const [, source, name] of picture_tags(html)) add_picture(name ?? '', source!);
    return html_words(html);
  };
  function add_picture(name: string, reference: string): void {
    const data = /^data:image\/([\w+.-]+);base64,(.+)$/s.exec(reference);
    const address = whole(reference);
    if (!data && !address.startsWith('/files/')) return;
    const end = data ? `.${data[1]!.replace(/\+.*/, '').replace('jpeg', 'jpg')}` : extname(address);
    files.push({
      name: (name.replace(/\\(.)/g, '$1') || `Picture ${files.length + 1}`) + end,
      async load() {
        const bytes = data
          ? Buffer.from(data[2]!, 'base64')
          : await read_file_for_agent(home.database, home.db_path, OWNER, address);
        if (!Buffer.isBuffer(bytes)) throw new FileNotLoaded(`“${name}” is not there any more.`);
        return { byte_count: bytes.length, bytes: one(bytes) };
      },
    });
  }
  let has_html = false;
  const text = map_content(body, {
    html: (html) => {
      has_html = true;
      return `${html_text(html)}\n`;
    },
    file: () => null,
  });
  for (const [, , reference] of text.matchAll(IMAGE))
    if (shown_kind(reference!) === 'HTML' && !pages.has(reference!)) {
      const page = await read_file_for_agent(home.database, home.db_path, OWNER, whole(reference!));
      pages.set(reference!, Buffer.isBuffer(page) ? html_text(page.toString('utf8')) : '');
    }
  return {
    text: text.replace(IMAGE, (_, name: string, reference: string) => {
      const kind = shown_kind(reference);
      if (kind === 'a picture') {
        add_picture(name, reference);
        return `(Picture: ${name || 'without a name'})`;
      }
      const link = `[${name || 'Open the file'}](${whole(reference)})`;
      return kind === 'HTML'
        ? [`${link} (a live page, open it in Regular Staff)`, pages.get(reference)]
            .filter(Boolean)
            .join('\n\n')
        : link;
    }),
    files,
    live: pages.size > 0 || has_html,
  };
}
export async function* one(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}
function* picture_tags(html: string): Generator<[string, string | undefined, string | undefined]> {
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const value = (name: string) =>
      new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
        .exec(tag)
        ?.slice(1)
        .find((found) => found !== undefined);
    const source = value('src');
    if (source) yield [tag, source, value('alt')];
  }
}
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '·',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rarr: '→',
  times: '×',
};
/** The words that a reader sees, with a line for each block. */
export function html_words(html: string): string {
  return html
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<(script|style|head|template|svg)\b[^]*?<\/\1\s*>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(?:h[1-6])\b[^>]*>\s*/gi, '\n\n**')
    .replace(/\s*<\/h[1-6]\s*>/gi, '**\n\n')
    .replace(/<\/t[dh]\s*>/gi, ' | ')
    .replace(
      /<br\b[^>]*>|<\/?(?:div|section|article|tr|label|option|dt|dd|button|legend)\b[^>]*>/gi,
      '\n',
    )
    .replace(
      /<\/?(?:p|table|ul|ol|form|fieldset|header|footer|main|blockquote|figure)\b[^>]*>/gi,
      '\n\n',
    )
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, decimal, hex, name: string) =>
      decimal || hex
        ? String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16))
        : (ENTITIES[name] ?? whole),
    )
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\*\*\*\*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
