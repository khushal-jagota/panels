import { MOST_FIGURES, ROWS } from "../config";

/** What the header knows about itself once its name and portrait have their places. */
export type HeaderPlacement = { width: number; height: number; nameHeight: number; stacked: boolean };
export type CrewPlace = { left: number; bottom: number; size: number; depth: number };
/** `clip` is the height below the ground of the picture, where the crew never shows. */
export type CrewPlaces = { places: CrewPlace[]; clip: number };

/** A card's own small number, from its ID, so that its crew looks the same after a reload. */
export function crewSerial(id: string): number {
  let value = 0;
  for (let i = 0; i < id.length; i += 1) value = (value * 31 + id.charCodeAt(i)) >>> 0;
  return value % 30;
}

/** Every place of one card's crew. The crew stands on the ground of the picture, right of the
 *  portrait and below the name. Whole pixels keep the pictures sharp. */
export function crewPlaces({ width, height, nameHeight, stacked }: HeaderPlacement, serial: number): CrewPlaces {
  // On the narrowest cards the name stands under the picture, whose ground is 84 px down.
  const clip = stacked ? height - 84 : 0;
  const edge = stacked ? 90 : 112;
  const room = width - edge - 14;
  const free = stacked ? 34 : (height - nameHeight) / 2;
  const rows = ROWS.find((choice) => free >= choice.free)!.rows;
  const places: CrewPlace[] = [];
  let left = MOST_FIGURES;
  rows.forEach(({ size, up }, row) => {
    const last = row === rows.length - 1;
    const step = Math.max(8, Math.min(size * 1.22, room / 7));
    const count = last ? left : Math.min(row ? Math.ceil(left / 2) : 11, Math.floor(room / step), left);
    left -= count;
    const pitch = Math.min(step * (last && row ? 1.25 : 1), (room - size * .6) / Math.max(1, count - .5));
    for (let i = 0; i < count; i += 1) {
      const shift = ((places.length * 37 + serial * 11) % 10) / 10 - .5;
      places.push({
        left: Math.round(edge + 6 + (i + (row % 2) * .5) * pitch + (pitch > 12 ? shift * 4 : 0) - size / 2),
        bottom: Math.round(clip + up - size * .16 + Math.abs(shift) * 2),
        size,
        depth: 3 - row,
      });
    }
  });
  return { places, clip };
}
