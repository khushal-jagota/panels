/** What each kind of part asks for, what it accepts, and the value that the card reads. */
import type { ItemsPart, PartValue, ProposalPart, SimplePart } from './contracts.ts';

/** Text limits read best as words. Models count words better than characters. */
const words = (characters: number) => Math.max(5, Math.round(characters / 6.5 / 5) * 5);

export function count_range(
  { min, max }: { readonly min?: number; readonly max?: number },
  one: string,
  many: string,
): string {
  const range =
    min && max
      ? min === max
        ? String(min)
        : `${min} to ${max}`
      : max
        ? `Up to ${max}`
        : min
          ? `${min} or more`
          : 'Any number of';
  return `${range} ${min === max && max === 1 ? one : many}`;
}

/** The parts that the sealed frame draws (`web/src/lib/proposalCard/frameParts.css`). */
export const BASIC_PARTS = `Plain HTML already has the look of Regular Staff, in light and dark. Write these plain, and choose no colour, size or edge for them:
- Buttons: <button>, class="main" for the one main thing, class="quiet" for a small one, class="danger" for one that deletes. disabled is off. aria-busy="true" shows that it works. aria-pressed on a row of buttons switches a view.
- Fields: <label>Name <input></label>, textarea, select, checkbox, radio, <input type="checkbox" role="switch">, <input type="range">. For a wrong value: aria-invalid="true", with a <small> after it that says why.
- A fold that opens into a card: <details><summary>Costs <small>3 lines</small></summary>...</details>.
- Also h1 to h4, p, small, a, lists, table, progress, meter, blockquote, code, pre, kbd, mark, fieldset. class="n" on th and td is a column of numbers.
Colour names, for what you draw yourself: var(--strong) for what matters most, var(--text), var(--quiet), var(--line) for a hairline, var(--fill) behind a small item, var(--field) for a sunken area, var(--on-strong) for words on var(--strong), var(--good) and var(--bad) for a result, var(--series-1) to var(--series-4) in a chart.
A whole page with its own <!doctype html> or <html> gets only the colour names.`;

/** How a page asks. `assets/htmlAnswers.js` reads the form. */
const ASK_IN_HTML = `To ask the User for choices or text, put the fields in <form data-answers>. Give each field a name in words that you will understand in the answer.
Buttons with the same name are one choice: <button name="Layout" value="Tabs">Tabs</button>. For a reason under each one: <button name="Plan" value="Now"><b>Move now</b><small>The flat is free</small></button>. Regular Staff marks the chosen one. To start with your pick, give its button aria-pressed="true". For a control of your own, keep its value in a hidden field, and draw it again when that field gets a change event.
The answers come back under the note of the decision. A field that the User did not change comes back as it stands. Add no send or copy button, and give a whole page a <title>.`;

const PAGE_LINKS = `A link to a page of Regular Staff opens that page when the User presses it: <a href="#/workspace/TICKET_ID">, <a href="#/workspace/manager/MANAGER_ID">, #/review or #/settings. A script cannot open it. The iPhone app opens it after its next update.`;

const HTML_HELP = `HTML, shown straight on the card, in light and dark. Write it here, or give one file: @artifacts/name.html
Scripts work, but it cannot reach Regular Staff. Put everything inside it, also pictures and scripts, because it cannot see your files.
${PAGE_LINKS}
${BASIC_PARTS}
- The card is the frame. Put no box, border, band or shadow around your content, no outer padding and no page background.
- The label above names this part. Start with the content, and say each thing once.
- One thing is large: the result, in an h1. A large number always has its label above it, which says what the number is: <small>Visitors each day</small><h1>1,240</h1>. The rest is plain text or small. Separate with space, not with lines or bars. Start everything at the left edge, also on a wide screen.
- Regular Staff gives everything the same width. Set no width, max-width or table-layout for text, controls and tables. Mark the chosen row of a table with aria-selected="true".
- For an amount, use input type=range. Regular Staff draws its datalist as marks: <option value="4" label="$4">. Add no other marks. It shows no number, so write the chosen amount next to it.
- A picture of a real thing, such as a sign or an app screen, has its own colours. Set all of them, also its background.
If you make your own drag, set touch-action: none on the piece that moves.
${ASK_IN_HTML}`;

const table_start = (columns: readonly string[]) =>
  [`| ${columns.join(' | ')} |`, `|${columns.map(() => '---').join('|')}|`] as const;

/** The rule for one part, in the words that the agent reads. */
export function part_rule(part: ProposalPart): string {
  switch (part.kind) {
    case 'text':
      return part.max_characters
        ? `Words and Markdown links only, at most ${part.max_characters} characters (about ${words(part.max_characters)} words).`
        : 'Words and Markdown links only.';
    case 'anything':
      return `Text, pictures, films and HTML, in any mix. HTML in the text shows live. Show a file with ![Name](artifacts/page.html), also a picture or a film.\n${ASK_IN_HTML}`;
    case 'draft':
      return `The ID of a saved email. Save the email first, with its files: \`panels service draft gmail send_email --input-json email.json\`. For a reply use reply_to_thread. Write plain text, without isHtml. Nothing goes out: the User reads the email in the proposal and presses Send. Never send it yourself. To change it, save a new one and file its ID.`;
    case 'number':
      return `One number${part.unit ? `, in ${part.unit}` : ''}, with no words.`;
    case 'choice':
      return `One of: ${part.options.join(' | ')}.`;
    case 'table':
      return `A Markdown table. Start with these two lines:\n${table_start(part.columns).join('\n')}`;
    case 'images':
      return part.max === 1
        ? 'One image: ![caption](artifacts/name.png)'
        : `${count_range(part, 'image', 'images')}. One per line: ![caption](artifacts/name.png)`;
    case 'file':
      return 'One file: artifacts/name';
    case 'html':
      return HTML_HELP;
    case 'items':
      return (
        `${count_range(part, 'time', 'times')}. Start each one with its own === ${part.id} line. In each one, start every part with its --- line:\n` +
        part.parts
          .map(
            (inner) =>
              `--- ${inner.id}${inner.optional ? '   (optional)' : ''}\n${part_rule(inner)} ${inner.guidance}`,
          )
          .join('\n')
      );
  }
}

const shown = (text: string, limit: number) => {
  const line = text.replace(/\s+/g, ' ');
  return line.length > limit ? line.slice(0, limit) + '…' : line;
};
/** Forgive what does not matter: `$1,250.50`, `6 minutes`, a long minus. */
function number_of(text: string, unit = ''): string | null {
  const plain = text
    .replace(unit, '')
    .replace(/[,\s$€£%]/g, '')
    .replace('−', '-');
  return /^[+-]?\d+(\.\d+)?$/.test(plain) ? plain : null;
}
/** Forgive `**Hold.**` for `Hold`. */
const option_of = (text: string, options: readonly string[]) => {
  const plain = (answer: string) =>
    answer
      .replace(/^\*+/, '')
      .replace(/[.*\s]+$/, '')
      .toLowerCase();
  return (
    options.find((option) => option === text) ??
    options.find((option) => plain(option) === plain(text)) ??
    null
  );
};
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll('\\|', '|'));
/** `![caption](path)`, one on each line. */
const read_image_line = (line: string) => /^!\[(.*)\]\(<?(.+?)>?\)$/.exec(line.trim());
/** A bare path, or the target of a Markdown link. */
export const file_reference = (text: string) =>
  /\(<?(.+?)>?\)$/.exec(text.trim())?.[1] ?? text.trim();
export const html_reference = (text: string) => /^@(\S+)$/.exec(text.trim())?.[1] ?? null;

export interface PartReading {
  /** Null when the content does not fit the part. */
  readonly value: PartValue | null;
  readonly problems: readonly string[];
}
/** Says why a named image, file or HTML file cannot be used, or null when it can. */
export type FindReference = (
  path: string,
  kind: 'images' | 'file' | 'html' | 'anything',
) => string | null;

const wrong = (...problems: string[]): PartReading => ({ value: null, problems });
const good = (value: PartValue): PartReading => ({ value, problems: [] });

/** Read one part. Its content is not empty. */
export function read_part(part: SimplePart, text: string, find: FindReference): PartReading {
  switch (part.kind) {
    case 'anything':
    case 'draft':
      return good(text);
    case 'text': {
      const length = [...text].length;
      return part.max_characters && length > part.max_characters
        ? wrong(
            `${length} characters. The limit is ${part.max_characters}. Cut ${length - part.max_characters}.`,
          )
        : good(text);
    }
    case 'number': {
      const value = number_of(text, part.unit);
      return value === null
        ? wrong(`found "${shown(text, 40)}". Write one number with no words, for example 12.5.`)
        : good(value);
    }
    case 'choice': {
      const value = option_of(text, part.options);
      return value === null
        ? wrong(`found "${shown(text, 40)}". Write one of: ${part.options.join(' | ')}.`)
        : good(value);
    }
    case 'table': {
      const lines = text.split('\n').filter((line) => line.trim().startsWith('|'));
      if (lines.length < 2 || !/^[\s|:-]+$/.test(lines[1]!))
        return wrong(
          `no Markdown table found. Start with ${table_start(part.columns).join(' and then ')}.`,
        );
      const [names, , ...rows] = lines.map(cells);
      const problems: string[] = [];
      if (names!.join('|').toLowerCase() !== part.columns.join('|').toLowerCase())
        problems.push(`the columns are ${names!.join(' | ')}. Use ${part.columns.join(' | ')}.`);
      rows.forEach((row, index) => {
        if (row.length !== part.columns.length)
          problems.push(`row ${index + 1} has ${row.length} cells. Write ${part.columns.length}.`);
      });
      return problems.length ? wrong(...problems) : good(rows);
    }
    case 'images': {
      const problems: string[] = [];
      const images: { caption: string; path: string }[] = [];
      for (const line of text.split('\n').filter((candidate) => candidate.trim())) {
        const found = read_image_line(line);
        if (!found) {
          problems.push(
            `"${shown(line, 50)}" is not an image line. Write ![caption](artifacts/name.png).`,
          );
          continue;
        }
        images.push({ caption: found[1]!, path: found[2]! });
        const problem = find(found[2]!, 'images');
        if (problem !== null) problems.push(problem);
      }
      if ((part.min && images.length < part.min) || (part.max && images.length > part.max))
        problems.push(
          `${images.length} image${images.length === 1 ? '' : 's'}. This part takes ${count_range(part, 'image', 'images').toLowerCase()}.`,
        );
      return problems.length ? wrong(...problems) : good(images);
    }
    case 'file': {
      const path = file_reference(text);
      const problem = find(path, 'file');
      return problem === null ? good(path) : wrong(problem);
    }
    case 'html': {
      const path = html_reference(text);
      if (path === null)
        return wrong('no HTML found. Write the HTML here, or give one file: @artifacts/name.html');
      const problem = find(path, 'html');
      return problem === null ? good(path) : wrong(problem);
    }
  }
}
export const is_items = (part: ProposalPart): part is ItemsPart => part.kind === 'items';
