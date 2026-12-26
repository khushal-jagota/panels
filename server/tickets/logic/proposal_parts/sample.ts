/** Content for a preview of a structure that nobody filled in yet. */
import type { ProposalPart, ProposalStructure } from './contracts.ts';

const SENTENCES =
  'This is sample text, so you can see its length and its place. The Worker writes the real words. ' +
  'Look at the order of the parts and at what stands out first. ';
const ANYTHING_TEXT =
  'The first draft is ready.\n\n- It covers all points of the Brief.\n- One question is still open.';
const picture = (at: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750"><rect width="600" height="750" fill="hsl(${200 + at * 40} 26% 50%)"/><text x="300" y="390" font-family="sans-serif" font-size="48" fill="#fff" text-anchor="middle">Picture ${at}</text></svg>`;
const HTML =
  '<small>Sample HTML</small><h1>128</h1><p>The Worker draws this part.</p><input type="range">';
const SAMPLE_EMAIL = 'To: ann@example.com  \nSubject: Sample email\n\n' + SENTENCES;
const LONGEST_TEXT = 320;

/** The filed text, and its files by path. */
export function sample_filing(structure: ProposalStructure): {
  text: string;
  files: ReadonlyMap<string, string>;
} {
  const files = new Map<string, string>();
  const count = (part: { min?: number; max?: number }, usual: number) =>
    Math.max(part.min ?? 1, Math.min(part.max ?? usual, usual));
  const content = (part: ProposalPart): string => {
    switch (part.kind) {
      case 'text': {
        const limit = Math.min(part.max_characters ?? LONGEST_TEXT, LONGEST_TEXT);
        if (limit < 60) return 'Sample title'.slice(0, limit);
        const text = SENTENCES.repeat(2).slice(0, limit);
        return text.slice(0, text.lastIndexOf('.') + 1 || text.lastIndexOf(' '));
      }
      case 'anything':
        return ANYTHING_TEXT;
      case 'draft':
        return SAMPLE_EMAIL;
      case 'number':
        return '128';
      case 'choice':
        return part.options[0]!;
      case 'table': {
        const row = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
        return [
          row(part.columns),
          `|${part.columns.map(() => '---').join('|')}|`,
          ...[1, 2, 3].map((at) =>
            row(part.columns.map((_, column) => (column ? `Sample ${at}` : `Row ${at}`))),
          ),
        ].join('\n');
      }
      case 'images':
        return Array.from({ length: count(part, 4) }, (_, at) => {
          const path = `artifacts/picture-${at + 1}.svg`;
          files.set(path, picture(at + 1));
          return `![Picture ${at + 1}](${path})`;
        }).join('\n');
      case 'file':
        files.set('artifacts/sample.txt', SENTENCES);
        return 'artifacts/sample.txt';
      case 'html':
        return HTML;
      case 'items':
        return Array.from({ length: count(part, 3) }, () =>
          part.parts.map((inner) => `--- ${inner.id}\n${content(inner)}`).join('\n'),
        ).join(`\n=== ${part.id}\n`);
    }
  };
  return { text: structure.map((part) => `=== ${part.id}\n${content(part)}`).join('\n'), files };
}
