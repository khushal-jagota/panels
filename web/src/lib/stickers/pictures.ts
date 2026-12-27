import type { Look } from "../avatars/avatars.svelte";
import { feltLook, loadFelt, paintFelt } from "../avatars/felt";

const { cos, sin, PI, max, min, round } = Math;
const FELT = 344;
/** 100 mm at 300 dots per inch. */
const PRINT_EDGE = 1181;
const canvas = (width: number, height = width) => Object.assign(document.createElement("canvas"), { width, height });

/** The character at any size: the felt grows from its 344 px art, and the eyes are drawn at full size. */
async function character(look: Look, edge: number): Promise<HTMLCanvasElement> {
  const felt = { ...feltLook(look.avatar, look.colour, look.black_and_white), tone: "soft" as const };
  await loadFelt(felt.character);
  const drawn = canvas(edge);
  drawn.getContext("2d", { willReadFrequently: true })!.imageSmoothingQuality = "high";
  paintFelt(drawn, FELT, "sticker", felt);
  return drawn;
}

/** Shows the sticker with the white edge that the shop cuts around it. */
export async function paintSticker(target: HTMLCanvasElement, look: Look, current: () => boolean): Promise<void> {
  const size = target.width, edge = size * .03, inner = round(size - 4 * edge), at = (size - inner) / 2;
  const drawn = await character(look, inner);
  if (!current()) return;
  const p = target.getContext("2d")!;
  p.clearRect(0, 0, size, size);
  for (let i = 0; i < 48; i++) p.drawImage(drawn, at + edge * cos(PI * i / 24), at + edge * sin(PI * i / 24));
  p.globalCompositeOperation = "source-in";
  p.fillStyle = "white";
  p.fillRect(0, 0, size, size);
  p.globalCompositeOperation = "source-over";
  p.drawImage(drawn, at, at);
  target.style.filter = drawn.style.filter;
}

/** The picture for the shop: no background, and the longest side at 300 dots per inch. */
async function printPicture(look: Look): Promise<Blob> {
  const edge = 1600, drawn = await character(look, edge);
  const p = drawn.getContext("2d")!, image = p.getImageData(0, 0, edge, edge), { data } = image;
  let left = edge, right = 0, top = edge, bottom = 0;
  for (let i = 0; i < data.length; i += 4) {
    // Safari has no canvas filter, so black and white is written into the pixels.
    if (look.black_and_white) data[i] = data[i + 1] = data[i + 2] = .2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2];
    if (data[i + 3] < 8) continue;
    const x = i / 4 % edge, y = i / 4 / edge | 0;
    left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y);
  }
  p.putImageData(image, 0, 0);
  const width = right - left + 1, height = bottom - top + 1, scale = PRINT_EDGE / max(width, height);
  const print = canvas(round(width * scale), round(height * scale)), q = print.getContext("2d")!;
  q.imageSmoothingQuality = "high";
  q.drawImage(drawn, left, top, width, height, 0, 0, print.width, print.height);
  return new Promise((done, fail) => print.toBlob((blob) => blob ? done(blob) : fail(new Error("The pictures could not be made.")), "image/png"));
}

export async function savePictures(looks: readonly Look[]): Promise<void> {
  const pictures = await Promise.all(looks.map(printPicture));
  for (const [index, picture] of pictures.entries()) {
    const href = URL.createObjectURL(picture);
    Object.assign(document.createElement("a"), { href, download: `sticker-${index + 1}-${looks[index].avatar.character}.png` }).click();
    // Safari keeps only the last of several downloads that start together.
    await new Promise((next) => setTimeout(next, 250));
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  }
}
