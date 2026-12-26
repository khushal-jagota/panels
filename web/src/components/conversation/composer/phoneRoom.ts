let canvas: CanvasRenderingContext2D | null = null;

/** Shorter words for a hint that has no room. */
const SHORTER: [RegExp, string[]][] = [[/note/i, ["Add a note", "Note"]], [/message/i, ["Message"]]];
/** Under this, a field is too narrow to type in, and the model leaves the line. */
const LEAST_FIELD_PX = 72;

function fits(input: HTMLTextAreaElement, words: string): boolean {
  const style = getComputedStyle(input);
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return true;
  canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return canvas.measureText(words).width + 2 <= input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}

/** Makes room in the line of a phone's message box: first the model shows only its mark, then the
 *  hint gets shorter, then both go. It answers with the hint to show. */
export function makePhoneRoom(box: HTMLElement, input: HTMLTextAreaElement, hint: string): string {
  delete box.dataset.modelShows;
  if (fits(input, hint)) return hint;
  box.dataset.modelShows = "mark";
  const words = [hint, ...SHORTER.find(([kind]) => kind.test(hint))?.[1] ?? []].filter((one) => one.length <= hint.length);
  const found = () => words.find((one) => fits(input, one));
  const shown = found();
  if (shown !== undefined || input.clientWidth >= LEAST_FIELD_PX) return shown ?? "";
  box.dataset.modelShows = "nothing";
  return found() ?? "";
}
