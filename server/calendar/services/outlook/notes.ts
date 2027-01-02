import MarkdownIt from 'markdown-it';
import { parseDocument, DomUtils } from 'htmlparser2';
const markdown = new MarkdownIt({ breaks: true });
interface Body {
  contentType: string;
  content: string;
}
function text(node: ReturnType<typeof parseDocument>['children'][number]): string {
  if (node.type === 'text') return node.data.replace(/[\r\n]+/g, ' ');
  if (node.type !== 'tag') return '';
  const inside = node.children.map(text).join('');
  switch (node.name) {
    case 'br':
      return '\n';
    case 'p':
    case 'div':
    case 'tr':
      return inside + '\n';
    case 'strong':
    case 'b':
      return '**' + inside + '**';
    case 'i':
    case 'em':
      return '*' + inside + '*';
    case 'li':
      return '- ' + inside.trim() + '\n';
    case 'a':
      return node.attribs.href ? '[' + inside + '](' + node.attribs.href + ')' : inside;
    default:
      return inside;
  }
}
export function notes(body: Body | undefined, online: boolean) {
  const value = body?.content ?? '';
  if (body?.contentType.toLowerCase() !== 'html')
    return { words: value, block: online ? null : '' };
  const parse = (s: string) => parseDocument(s, { withStartIndices: true, withEndIndices: true });
  const doc = parse(value);
  let block: string | null = online ? null : '';
  if (online) {
    // A Teams meeting owns the entire block, including its localized text and dial-in details.
    const sections = DomUtils.findAll(
      (n) =>
        n.attribs.class?.split(/\s+/).includes('me-email-text') || n.attribs.id === 'meetup-join',
      doc.children,
    );
    const section = sections.find(
      (n) =>
        n.name === 'div' &&
        DomUtils.findOne(
          (a) => /teams\.(microsoft|live)\.com\//i.test(a.attribs.href ?? ''),
          n.children,
        ),
    );
    if (section && section.startIndex != null && section.endIndex != null) {
      block = value.slice(section.startIndex, section.endIndex + 1);
    } else {
      const dividers = [...value.matchAll(/_{20,}/g)];
      if (dividers.length === 2) {
        const part = value.slice(dividers[0].index, dividers[1].index! + dividers[1][0].length);
        if (/teams\.(microsoft|live)\.com\//i.test(part)) block = part;
      }
    }
  }
  const words = (block ? parse(value.replace(block, '')) : doc).children.map(text).join('').trim();
  return { words, block };
}
export function html(words: string, block: string | null) {
  if (block === null)
    throw Error('Outlook did not separate the meeting details from the notes. Nothing changed.');
  return { contentType: 'html', content: markdown.render(words) + block };
}
