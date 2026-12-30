import { MOST_FIGURES, ROWS } from "../config";

export type HeaderPlacement = { width: number; height: number; nameHeight: number; stacked: boolean; phone: boolean; portrait: number; crewLeft: number };
export type CrewPlace = { left: number; bottom: number; size: number; depth: number };
/** `clip` is the height below the ground of the picture, where the crew never shows. */
export type CrewPlaces = { places: CrewPlace[]; clip: number };

/** From the ID, so that a crew looks the same after a reload. */
export function crewSerial(id: string): number {
  let value = 0;
  for (let i = 0; i < id.length; i += 1) value = (value * 31 + id.charCodeAt(i)) >>> 0;
  return value % 30;
}

/** One row on the bottom edge of the card. The figures stand closer together when `count` does not fit. */
function crewRow({ width, height, nameHeight, crewLeft }: HeaderPlacement, count: number): CrewPlaces {
  const size = Math.round(Math.min(22, (height - nameHeight) / 2 * 1.12));
  const pitch = Math.min(size * 1.15, (width - crewLeft - 13 - size) / Math.max(1, count - 1));
  const places = Array.from({ length: MOST_FIGURES }, (_, i) =>
    ({ left: Math.round(crewLeft + i * pitch), bottom: Math.round(size * -.14), size, depth: 1 }));
  return { places, clip: 0 };
}

/** `count` is the number of seats up to the last one in use. Whole pixels keep the pictures sharp. */
export function crewPlaces(placement: HeaderPlacement, serial: number, count: number): CrewPlaces {
  const { width, height, nameHeight, stacked, phone, portrait, crewLeft } = placement;
  if (!stacked && !phone) return crewRow(placement, count);
  // On the narrowest cards the name stands under the picture, whose ground is 12 px below it.
  const clip = stacked ? height - (portrait + 12) : 0;
  const room = width - crewLeft - 14;
  const free = stacked ? 34 : (height - nameHeight) / 2;
  const rows = ROWS.find((choice) => free >= choice.free)!.rows;
  const places: CrewPlace[] = [];
  let left = MOST_FIGURES;
  rows.forEach(({ size, up }, row) => {
    const last = row === rows.length - 1;
    const step = Math.max(8, Math.min(size * 1.22, room / 7));
    const inRow = last ? left : Math.min(row ? Math.ceil(left / 2) : 11, Math.floor(room / step), left);
    left -= inRow;
    const pitch = Math.min(step * (last && row ? 1.25 : 1), (room - size * .6) / Math.max(1, inRow - .5));
    for (let i = 0; i < inRow; i += 1) {
      const shift = ((places.length * 37 + serial * 11) % 10) / 10 - .5;
      places.push({
        left: Math.round(crewLeft + 6 + (i + (row % 2) * .5) * pitch + (pitch > 12 ? shift * 4 : 0) - size / 2),
        bottom: Math.round(clip + up - size * .16 + Math.abs(shift) * 2),
        size,
        depth: 3 - row,
      });
    }
  });
  return { places, clip };
}
