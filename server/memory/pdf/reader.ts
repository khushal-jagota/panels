/** The process that `pdf.ts` starts: a PDF in, `pdf.json` and the page pictures out. */
import '../../core/take_settings.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { PDFiumLibrary, type PDFiumPage } from '@hyzyla/pdfium';

const MEMORY_BYTES = 1024 ** 3;
const PICTURE_PIXELS = 1600;
/** A page with fewer characters can hold its words in a form that is no text. */
const FEW_CHARACTERS = 40;
/** In points. White areas and thinner shapes are no drawing. */
const LINE_WIDTH = 3;
const PATH = 2;
const TEXT = 1;
const FORM = 5;

type Pdfium = Record<
  | '_FPDFPageObj_GetType'
  | '_FPDFPageObj_GetBounds'
  | '_FPDFPageObj_GetFillColor'
  | '_FPDFPageObj_GetStrokeColor'
  | '_FPDFPath_GetDrawMode'
  | '_FPDFFormObj_CountObjects'
  | '_FPDFFormObj_GetObject'
  | '_FPDFPage_CountObjects'
  | '_FPDFPage_GetObject'
  | '_FPDFText_CountChars'
  | '_FPDFText_GetUnicode'
  | '_FPDFText_HasUnicodeMapError'
  | '_malloc',
  (...numbers: number[]) => number
> & { readonly HEAPU8: Uint8Array };

// PDFium can ask for 2 GB. Without memory it leaves pictures out and says nothing, so this ends it.
const grow = WebAssembly.Memory.prototype.grow;
WebAssembly.Memory.prototype.grow = function (pages) {
  if (this.buffer.byteLength + pages * 65_536 > MEMORY_BYTES) {
    console.error('This PDF needs too much memory');
    process.exit(1);
  }
  return grow.call(this, pages);
};

const [path, folder, from, most] = process.argv.slice(2) as [string, string, string, string];
const library = await PDFiumLibrary.init();
const pdfium = library['module'] as unknown as Pdfium;
/** Room for the four numbers that a question about an object gives back. */
const room = pdfium._malloc(16);
const numbers = () => new DataView(pdfium.HEAPU8.buffer, room, 16);

function is_seen(object: number, color: 'Fill' | 'Stroke'): boolean {
  if (!pdfium[`_FPDFPageObj_Get${color}Color`](object, room, room + 4, room + 8, room + 12))
    return true;
  const [red, green, blue, alpha] = [0, 4, 8, 12].map((at) => numbers().getUint32(at, true));
  return alpha !== 0 && !(red === 255 && green === 255 && blue === 255);
}
/** The level lines by their left and right end, each with its heights, and whether one line is upright. */
interface Lines {
  readonly level: Map<string, Set<number>>;
  has_upright: boolean;
}
/** Text loses the empty cells of a table. Lines under words start and end at different places. */
const has_table = ({ level, has_upright }: Lines) =>
  (has_upright && level.size > 0) || [...level.values()].some(({ size }) => size >= 3);
function is_drawing(object: number, lines: Lines): boolean {
  const type = pdfium._FPDFPageObj_GetType(object);
  if (type === TEXT) return false;
  if (type === FORM) {
    const count = pdfium._FPDFFormObj_CountObjects(object);
    return Array.from({ length: count }, (_, n) => n).some((n) =>
      is_drawing(pdfium._FPDFFormObj_GetObject(object, n), lines),
    );
  }
  if (type !== PATH) return true;
  pdfium._FPDFPath_GetDrawMode(object, room, room + 4);
  const has_fill = numbers().getInt32(0, true) !== 0;
  const has_stroke = numbers().getInt32(4, true) !== 0;
  if (!(has_fill && is_seen(object, 'Fill')) && !(has_stroke && is_seen(object, 'Stroke')))
    return false;
  if (!pdfium._FPDFPageObj_GetBounds(object, room, room + 4, room + 8, room + 12)) return false;
  const [left, bottom, right, top] = [0, 4, 8, 12].map((at) => numbers().getFloat32(at, true));
  const is_wide = right! - left! > LINE_WIDTH;
  const is_high = top! - bottom! > LINE_WIDTH;
  if (is_wide && !is_high) {
    const ends = `${Math.round(left!)} ${Math.round(right!)}`;
    lines.level.set(ends, (lines.level.get(ends) ?? new Set()).add(Math.round(bottom!)));
  }
  if (is_high && !is_wide) lines.has_upright = true;
  return is_wide && is_high;
}
function has_drawing_or_table(page: PDFiumPage): boolean {
  const count = pdfium._FPDFPage_CountObjects(page['pageIdx']);
  const lines: Lines = { level: new Map(), has_upright: false };
  for (let n = 0; n < count; n++)
    if (is_drawing(pdfium._FPDFPage_GetObject(page['pageIdx'], n), lines)) return true;
  return has_table(lines);
}
/** Characters without a known letter, for example of a font that the file does not explain. */
function has_unknown_letters(page: PDFiumPage): boolean {
  const text = page['loadTextPage']();
  const count = pdfium._FPDFText_CountChars(text);
  for (let n = 0; n < count; n++) {
    const letter = pdfium._FPDFText_GetUnicode(text, n);
    if (letter === 0 || letter === 0xfffd || pdfium._FPDFText_HasUnicodeMapError(text, n) === 1)
      return true;
  }
  return false;
}
function png({ data, width, height }: { data: Uint8Array; width: number; height: number }) {
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0, to = 0; y < height; y++) {
    to++;
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      rows[to++] = data[at]!;
      rows[to++] = data[at + 1]!;
      rows[to++] = data[at + 2]!;
    }
  }
  const part = (name: string, bytes: Buffer) => {
    const whole = Buffer.alloc(12 + bytes.length);
    whole.writeUInt32BE(bytes.length);
    whole.write(name, 4);
    bytes.copy(whole, 8);
    whole.writeUInt32BE(crc32(whole.subarray(4, 8 + bytes.length)), 8 + bytes.length);
    return whole;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    part('IHDR', header),
    part('IDAT', deflateSync(rows)),
    part('IEND', Buffer.alloc(0)),
  ]);
}
async function read() {
  const texts: string[] = [];
  let pictures = 0;
  let shown = 0;
  let document;
  try {
    document = await library.loadDocument(await readFile(path));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Password'))
      return { needs_password: true };
    throw error;
  }
  for (const page of document.pages()) {
    // PDFium puts U+FFFE in place of a hyphen at the end of a line.
    let text = page.getText().replaceAll('\r\n', '\n').replaceAll('\ufffe', '-\n');
    const is_unclear = has_unknown_letters(page);
    if (is_unclear) text += '\n[Some words on this page could not be read as text.]';
    texts.push(text);
    if (
      is_unclear ||
      text.replace(/\s/g, '').length < FEW_CHARACTERS ||
      has_drawing_or_table(page)
    ) {
      if (pictures >= Number(from) && shown < Number(most)) {
        const { originalWidth, originalHeight } = page.getOriginalSize();
        const picture = await page.render({
          scale: PICTURE_PIXELS / Math.max(originalWidth, originalHeight),
          render: 'bitmap',
        });
        await writeFile(join(folder, `${shown++}.png`), png(picture));
      }
      pictures++;
    }
    page.close();
  }
  return { text: texts.join('\f'), pictures, shown };
}
await writeFile(join(folder, 'pdf.json'), JSON.stringify(await read()));
