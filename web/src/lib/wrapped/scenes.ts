import type { Look, MonthLook } from "./looks";
import { blinks, both, box, chance, clamp, cloth, comes, disc, fitted, goes, headline, inkOn, mix, out, part, person, staff, stitch, TAU, words, type Pen, type Pose, type Who } from "./draw";

export type Room = { w: number; h: number; foot: number; wide: boolean; art: { x: number; y: number; w: number; h: number }; at: (selector: string) => { x: number; y: number; w: number; h: number } };
/** `t` is the time since the words came, and `life` never stops, so that eyes can blink. */
export type Moment = { t: number; life: number };
export type Scene = { ends: number; class?: "whole" | "right" | "over"; draw: (p: Pen, room: Room, now: Moment, look: Look, o: Cast & { draws: any; month: MonthLook; cheer: number }) => void };
export type Cast = { lead: Who; all: Who[]; extra: Who };
const { sin, cos, min, max, floor, ceil, sqrt, PI, abs } = Math;

/** Rows of squares that fill a box as well as they can. */
function tiles(n: number, w: number, h: number, most = 60) {
  let size = min(most, sqrt(w * h / max(1, n)) + 1);
  while (size > 2 && floor(w / size) * floor(h / size) < n) size -= .25;
  return { size, columns: max(1, min(n, floor(w / size))) };
}
const letter = (p: Pen, x: number, y: number, w: number, turn: number, seal: string) => {
  const h = w * .64; p.save(); p.translate(x, y); p.rotate(turn); box(p, -w / 2, -h / 2, w, h, 4, "#fbf4e4", 3);
  p.strokeStyle = "#cdbd9d"; p.lineWidth = 1.4; p.beginPath(); p.moveTo(-w / 2 + 3, -h / 2 + 3); p.lineTo(0, h * .1); p.lineTo(w / 2 - 3, -h / 2 + 3); p.stroke(); disc(p, 0, h * .12, w * .06, seal); p.restore();
};

/** The staff on the cover, each at their place. `on_the_way` says how far each one still is from it. */
function crew(p: Pen, room: Room, life: number, all: Who[], on_the_way: (k: number, size: number, x: number) => { across?: number; down?: number; scale?: number; tilt?: number }, t: number) {
  const { w, foot, wide } = room, high = (foot - room.art.y) * (wide ? .72 : .66), words = room.at(".x"), low = wide && foot - words.y - words.h < min(w * .34, high, 460) * .87, art = !wide ? { x: 0, w } : low ? { x: w * .43, w: w * .56 } : { x: w * .3, w: w * .68 }, size = min(art.w * (wide ? .5 : .56), high, 460), places = all.slice(0, 7);
  p.save(); p.beginPath(); p.rect(0, 0, w, foot); p.clip();
  const order = places.map((_, i) => i).sort((a, b) => abs(b - (places.length - 1) / 2) - abs(a - (places.length - 1) / 2) || a - b).reverse();
  const front = order.map((i) => places.length === 1 ? 0 : i / (places.length - 1) - .5);
  places.map((who, k) => ({ who, k, at: front[k] })).sort((a, b) => abs(b.at) - abs(a.at)).forEach(({ who, k, at }) => {
    const own = size * (1 - abs(at) * .56), x = art.x + art.w / 2 + at * (art.w - own * (wide ? .8 : .7)), { across = 0, down = 0, scale = 1, tilt = 0 } = on_the_way(k, own, x);
    staff(p, who, x + across, foot + down - abs(at) * size * .22, own * scale, { tilt, blink: max(blinks(life, k), t > 3 && t < 3.16 ? 1 : 0), gx: clamp(-at * 1.4, -.7, .7) * (1 - comes(t, 2.7, .4)), gy: .2 * (1 - comes(t, 2.7, .4)) });
  });
  p.restore();
}
/** The first colour that is clearly another one than all of these. */
const unlike = (others: string[], from: string[]) => {
  const parts = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)), far = (a: string, b: string) => Math.hypot(...parts(a).map((v, i) => v - parts(b)[i]));
  return from.find((one) => others.every((other) => far(one, other) > 105)) ?? from[0];
};
/** A bow, with its knot at 0, 0. `r` is the size of one loop. */
function bow(p: Pen, r: number, turn: number, ribbon: string, knot = .34) {
  for (const side of [-1, 1]) { p.save(); p.scale(side, 1); p.rotate(turn);
    p.shadowColor = "rgba(8,4,12,.35)"; p.shadowBlur = 8; p.shadowOffsetY = 5; p.fillStyle = cloth(p, ribbon); p.beginPath(); p.moveTo(0, 0); p.bezierCurveTo(r * .5, -r * 1.15, r * 2, -r * .95, r * 1.75, 0); p.bezierCurveTo(r * 1.9, r * .55, r * .6, r * .5, 0, 0); p.fill(); p.shadowColor = "transparent";
    p.fillStyle = "#1a0f08"; p.globalAlpha = .32; p.beginPath(); p.ellipse(r * 1.12, -r * .14, r * .42, r * .27, .1, 0, TAU); p.fill(); p.restore(); }
  box(p, -r * knot, -r * knot, r * knot * 2, r * knot * 2, r * .2, ribbon, 4);
}

export const SCENES: Record<string, Scene> = {
  /** The month is a parcel. The ribbon goes, the paper opens, and the staff stand there. */
  cover: {
    ends: 4.6, class: "over",
    draw(p, room, { t, life }, look, { all, month }) {
      const { w, h, wide } = room, open = goes(t, 1.15, .85);
      if (open > 0) crew(p, room, life, all, (k, own) => ({ down: (1 - comes(t, 1.75 + k * .07, .6)) * own * 1.2 }), t);
      if (open >= 1) return;
      const cx = wide ? w * .5 : w * .5, cy = h * .47, band = min(w, h) * .13, slip = goes(t, .62, .7), loose = comes(t, .45, .4);
      for (const side of [-1, 1]) {
        p.save(); p.translate(side * open * w * .56, 0); p.rotate(side * open * .05); p.beginPath(); p.rect(side < 0 ? -40 : cx, -60, side < 0 ? cx + 40 : w - cx + 60, h + 120);
        p.shadowColor = "rgba(0,0,0,.45)"; p.shadowBlur = 24; p.fillStyle = month.paper; p.fill(); p.shadowColor = "transparent"; p.fillStyle = cloth(p, month.paper); p.fill();
        p.fillStyle = month.edge; p.globalAlpha = .55; p.fillRect(cx - (side < 0 ? 3 : 0), -60, 3, h + 120); p.restore();
      }
      if (slip < 1) {
        box(p, cx - band / 2, -20 - slip * h * 1.2, band, h + 40, 2, month.ribbon, 6); stitch(p, cx - band / 2, -40 - slip * h * 1.2, band, h + 80, 2, month.edge, 6, 1.4);
        box(p, -20 - slip * w * 1.2, cy - band / 2, w + 40, band, 2, month.ribbon, 6); stitch(p, -40 - slip * w * 1.2, cy - band / 2, w + 80, band, 2, month.edge, 6, 1.4);
        const r = band * 1.25 * (1 - loose * .55); p.save(); p.translate(cx, cy - slip * h * 1.2);
        bow(p, r, -.32 + loose * .5, month.ribbon); p.restore();
      }
    }
  },
  /** The same cover for a video, which people meet without a word before it: a present stands there, somebody knocks from inside, and the staff jump out. */
  present: {
    ends: 4.6, class: "over",
    draw(p, room, { t, life }, look, { all, month, draws }) {
      const { w, foot } = room, cx = w / 2, bw = min(w * .76, foot * .5), bh = bw * .72, lw = bw * 1.09, lh = bw * .21, band = bw * .15, edge = foot - bh;
      const tiles = month.tiles.map(([colour]) => colour), paper = unlike([look.bg], [month.paper, ...tiles]), ribbon = unlike([look.bg, paper], [month.ribbon, look.hi, "#f4e8d0", ...tiles]), card = unlike([paper, ribbon, look.bg], [look.hi, "#fbf4e4", ...tiles]);
      const knock = (at: number, much: number) => { const v = part(t, at, .34); return v > 0 && v < 1 ? sin(v * PI * 3) * (1 - v) * much : 0; }, tilt = knock(.42, .035) + knock(.84, .06), hop = max(0, sin(part(t, .42, .22) * PI)) * 5 + max(0, sin(part(t, .84, .24) * PI)) * 13;
      const loose = goes(t, 1.1, .26), off = part(t, 1.3, 1), sinks = goes(t, 1.76, .42), squash = 1 - .07 * sin(part(t, 1.2, .24) * PI);
      if (off > 0) crew(p, room, life, all, (k, own, x) => { const v = part(t, 1.26 + k * .04, .78), land = 1 - part(t, 2.04 + k * .04, .22); return { across: (cx - x) * (1 - both(clamp((v - .2) / .8))), down: (1 - v) * bh * .8 - sin(v * PI) * bh * (1.02 - k * .07) + (v >= 1 ? sin(land * PI) * own * .035 : 0), scale: mix(.6, 1, out(v)), tilt: (1 - v) * (k % 2 ? .5 : -.5) * min(1, v * 4) }; }, t);
      // The headline is there from the first picture, and the lid takes it along.
      const up = off * foot * (1.9 - off * .5); headline(p, draws.title, 24, foot * .075, w - 48, foot * .3, look.fg, (bottom) => min(0, edge - lh - bw * .28 - up - bottom));
      p.save(); p.beginPath(); p.rect(0, 0, w, foot); p.clip(); p.translate(cx, foot + sinks * bh * 1.15 - hop); p.rotate(tilt); p.scale(2 - squash, squash); p.translate(-cx, -foot);
      if (sinks < 1) {
        const x = cx - bw / 2; box(p, x, edge, bw, bh + 12, 10, paper, 7); stitch(p, x, edge, bw, bh + 30, 10, look.stitch, 9, 1.6);
        if (loose < 1) { // The ribbon runs back round the box.
          p.save(); p.beginPath(); p.rect(x, edge, bw, bh); p.clip(); const half = (bw / 2) * (1 - loose);
          for (const left of [x - 4, x + bw - half + 4]) { box(p, left, edge + bh * .4, half, band, 2, ribbon, 4); stitch(p, left - 20, edge + bh * .4, half + 40, band, 2, month.edge, 5, 1.3); }
          box(p, cx - band / 2, edge - 10 + loose * bh * 1.2, band, bh + 30, 2, ribbon, 4); stitch(p, cx - band / 2, edge - 30 + loose * bh * 1.2, band, bh + 60, 2, month.edge, 5, 1.3); p.restore();
        }
      }
      p.restore();
      if (off < 1) {
        p.save(); p.translate(cx, foot - hop); p.rotate(tilt); p.translate(off * w * .5, -bh - lh / 2 - up); p.rotate(off * 2.2); p.scale(2 - squash, squash);
        box(p, -lw / 2, -lh / 2, lw, lh, 9, paper, 6); p.fillStyle = "rgba(255,255,255,.06)"; p.beginPath(); p.roundRect(-lw / 2, -lh / 2, lw, lh, 9); p.fill(); stitch(p, -lw / 2, -lh / 2, lw, lh, 9, look.stitch, 7, 1.6);
        box(p, -band / 2, -lh / 2 - 1, band, lh + 2, 2, ribbon, 3); p.save(); p.beginPath(); p.rect(-band, -lh / 2, band * 2, lh); p.clip(); stitch(p, -band / 2, -lh / 2 - 20, band, lh + 40, 2, month.edge, 5, 1.3); p.restore(); p.translate(0, -lh / 2 - bw * .02); bow(p, bw * .2 * (1 + .12 * sin(part(t, 1.1, .3) * PI)), -.32, ribbon);
        const tag = bw * .4, swing = .5 + tilt * 5 + sin(life * 2.4) * .03 + off * 2; p.rotate(swing); p.strokeStyle = ribbon; p.lineWidth = 1.6; p.beginPath(); p.moveTo(0, 0); p.lineTo(tag * .34, 0); p.stroke();
        p.fillStyle = "rgba(8,4,12,.28)"; const shape = (by: number) => { p.beginPath(); p.moveTo(tag * .3, by); p.lineTo(tag * .48, by - tag * .2); p.lineTo(tag * 1.42, by - tag * .2); p.lineTo(tag * 1.42, by + tag * .2); p.lineTo(tag * .48, by + tag * .2); p.closePath(); p.fill(); }; shape(4); p.fillStyle = cloth(p, card); shape(0); disc(p, tag * .43, 0, 2.6, look.ledge); fitted(p, draws.name, tag * .95, 0, tag * .78, tag * .26, inkOn(card)); p.restore();
      }
      p.save(); p.beginPath(); p.rect(0, 0, w, foot); p.clip();
      if (off > 0) for (let i = 0; i < 22; i++) { // Scraps of the paper fly out with them.
        const v = t - 1.3 - chance(i) * .1, side = (chance(i + 40) - .5) * 2; if (v < 0 || v > 1.5) continue;
        p.save(); p.translate(cx + side * w * .62 * out(min(1, v / 1.1)), edge - (chance(i + 80) * .55 + .55) * foot * 1.05 * v + foot * .95 * v * v); p.rotate(v * 7 * side + i); p.scale(1, .35 + abs(cos(v * 9 + i)) * .65); const [colour] = month.tiles[i % month.tiles.length]; p.fillStyle = i % 3 ? colour : ribbon; p.fillRect(-4.5, -3, 9, 6); p.restore();
      }
      p.restore();
    }
  },
  hits: {
    ends: 3.4, class: "whole",
    draw(p, room, { t, life }, look, { all, month, extra }) {
      const cast = [...all.slice(1), all[0], extra, ...month.extras.map(([character, eyes, colour]) => ({ character, eyes, colour }))];
      for (let i = 0; i < 5; i++) {
        const row = room.at(`[data-row="${i}"]`), come = comes(t, .5 + i * .22, .55), x = row.x + (1 - come) * -row.w * 1.1;
        if (come <= 0) continue;
        box(p, x, row.y, row.w, row.h, 12, i ? look.b : look.a, 4); stitch(p, x, row.y, row.w, row.h, 12, i ? look.ledge : "#ffd7c4", 5, 1.4);
        const size = min(row.h * 1.2, room.wide ? (i ? 92 : 150) : (i ? 74 : 92));
        p.save(); p.beginPath(); p.rect(x, row.y - size, row.w, row.h + size - 1); p.clip();
        staff(p, cast[i], x + (room.wide ? 66 : 42) + (i ? 0 : 4), row.y + row.h, size, { blink: blinks(life, i + 3), hit: sin(part(t, .9 + i * .22, .4) * PI), gx: .5 }); p.restore();
      }
    }
  },
  spotlight: {
    ends: 4.4,
    draw(p, room, { t, life }, look, { all, draws, lead }) {
      const { art, foot, w, wide } = room, row: Who[] = (draws.cast ?? all).slice(0, 5), n = row.length, step = art.w / n, size = min(step * 1.5, art.h * .5, 250);
      const middle = (i: number) => art.x + step * (i + .5), order = row.map((_, i) => i).sort((a, b) => chance(a + 4) - chance(b + 4)), at = order.indexOf(0);
      const way = goes(t, .7, .8) * -1 + goes(t, 1.7, .9), x = mix(middle(n - 1), middle(0), goes(t, .7, .8)), beam = mix(x, middle(at), clamp(way + 1) * goes(t, 1.7, .9)), y = foot - size * .5, r = size * .8, lit = comes(t, .4, .5), top = wide ? -30 : art.y + 4, grown = comes(t, 2.65, .5);
      row.map((_, k) => row.length - 1 - k).forEach((k) => { const who = row[k], i = order.indexOf(k), light = clamp(1.5 - abs(beam - middle(i)) / (r * .8)) * lit; staff(p, who, middle(i), foot + (1 - comes(t, .1 + i * .08, .6)) * size * 1.1, size * (k ? 1 : 1 + .42 * grown), { dim: 1 - light, blink: light > .9 && t > 2.7 && t < 2.9 ? 1 : blinks(life, k), gx: clamp((beam - middle(i)) / size, -.9, .9) * (k ? 1 : 1 - comes(t, 2.7, .3)), hit: k ? 0 : sin(part(t, 2.65, .4) * PI) }); });
      p.save(); p.globalAlpha = lit * .34; p.globalCompositeOperation = "lighter"; const glow = p.createLinearGradient(0, top, 0, foot); glow.addColorStop(0, look.a); glow.addColorStop(1, look.a + "55"); p.fillStyle = glow;
      p.beginPath(); p.moveTo(beam - 14, top); p.lineTo(beam + 14, top); p.lineTo(beam + r, y); p.ellipse(beam, y, r, r * 1.02, 0, 0, PI); p.closePath(); p.fill(); p.restore(); p.globalAlpha = comes(t, .1, .4); if (!wide) box(p, 16, top - 8, w - 32, 9, 4, look.b, 3); box(p, beam - 22, top - 10, 44, 24, 6, look.b, 3); p.globalAlpha = 1; void lead;
    }
  },
  grid: {
    ends: 4.8,
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, size = min(art.w * .42, art.h * (wide ? .42 : .44), 300), h = art.h - size * .82 - 16, { size: side, columns } = tiles(draws.all, art.w - 44, h, 58), rows = ceil(draws.all / columns), x = art.x + (art.w - columns * side) / 2, y = art.y + max(0, (h - rows * side) / 2) + 4, gap = max(1, side * .1);
      const order = Array.from({ length: draws.all }, (_, i) => i).sort((a, b) => chance(a + 71) - chance(b + 71)), found = new Map(order.slice(0, draws.some).map((i, k) => [i, k]));
      for (let i = 0; i < draws.all; i++) {
        const come = comes(t, .35 + i * 1.1 / draws.all, .3); if (come <= 0) continue;
        const k = found.get(i), turn = k == null ? 0 : goes(t, 2.1 + k * 1.3 / draws.some, .3), left = x + i % columns * side + gap / 2, top = y + floor(i / columns) * side + gap / 2, s = side - gap;
        p.save(); p.translate(left + s / 2, top + s / 2); p.scale(come * max(.04, abs(cos(turn * PI))), come); box(p, -s / 2, -s / 2, s, s, 4, turn > .5 ? look.b : look.a, 2); p.restore();
      }
      staff(p, lead, art.x + art.w * .5, foot + (1 - comes(t, .1, .7)) * size, size, { gy: -.9 + .9 * comes(t, 4.1, .4), gx: t < 4.1 ? sin(t * 3) * .6 : 0, blink: blinks(life, 5) });
    }
  },
  sign: {
    ends: 6.4,
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, titles: string[] = draws.titles, w = min(art.w * (wide ? .94 : .88), 560), h = w * (wide ? .3 : .27), size = min(art.w * .8, wide ? art.h * .56 : (art.h - h - 30) * 1.04, 400), x = art.x + art.w / 2, bar = wide ? -20 : art.y + 4;
      const come = comes(t, .35, .8), y = (wide ? max(art.y + h, foot - size * .98 - h * .95) : bar + 24 + h / 2) - (1 - come) * (art.h * .9 + h), step = min(.95, 4.4 / max(1, titles.length - 1));
      let turned = 0, turn = 0; for (let i = 1; i < titles.length; i++) { const v = goes(t, 1.2 + (i - 1) * step, .42); turned += v > .5 ? 1 : 0; if (v > 0 && v < 1) turn = v; }
      p.save(); p.beginPath(); p.rect(0, max(0, bar), room.w, room.h); p.clip(); p.translate(x, y - art.h); p.rotate(sin(life * 1.1) * .01); p.translate(0, art.h); p.strokeStyle = look.ledge; p.lineWidth = 4;
      for (const at of [-.36, .36]) { p.beginPath(); p.moveTo(w * at, -h / 2); p.lineTo(w * at, -art.h * 2.4); p.stroke(); }
      p.scale(1, max(.03, abs(cos(turn * PI)))); const dark = turned % 2 === 1; box(p, -w / 2, -h / 2, w, h, 14, dark ? look.b : look.a, 7); stitch(p, -w / 2, -h / 2, w, h, 14, dark ? "#b98f56" : look.stitch, 8, 2);
      fitted(p, titles[turned], 0, 0, w * .84, h * .66, inkOn(dark ? look.b : look.a)); p.restore();
      if (!wide) { p.globalAlpha = comes(t, .2, .4); box(p, 16, bar - 6, room.w - 32, 10, 5, look.ledge, 3); p.globalAlpha = 1; }
      staff(p, lead, x, foot + (1 - comes(t, .1, .8)) * size, size, { gy: -.8 + .8 * comes(t, 1.4 + (titles.length - 1) * step, .4), hit: sin(turn * PI) * .8, blink: max(blinks(life, 6), turn > .3 && turn < .7 ? 1 : 0) });
    }
  },
  papers: {
    ends: 6, class: "right",
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, n = min(6, draws.n), h = min(art.h * (wide ? .8 : .9), (wide ? art.w * .62 : art.w * .52) * 1.3), w = h / 1.3, x = art.x + (wide ? w / 2 + 50 : 24 + w / 2), y = foot - h / 2 - (wide ? art.h * .07 : 14), step = min(.72, 3.6 / n);
      const sheet = (seed: number, comesAt: number, falls: number | null) => {
        const come = comes(t, comesAt, .45), fall = falls == null ? 0 : part(t, falls, .55); if (come <= 0 || fall >= 1) return;
        p.save(); p.translate(x - fall * w * .3, y - (1 - come) * (art.h + h) + fall * fall * room.h); p.rotate((falls == null ? 0 : (chance(seed) - .5) * .08) - fall * .5);
        p.fillStyle = "rgba(0,0,0,.3)"; p.fillRect(-w / 2 + 5, -h / 2 + 8, w, h); p.fillStyle = cloth(p, falls == null ? "#fffaf0" : look.b); p.fillRect(-w / 2, -h / 2, w, h);
        p.fillStyle = look.bg; p.globalAlpha = .85; p.fillRect(-w * .36, -h * .36, w * (.34 + .34 * chance(seed + 1)), h * .05); p.globalAlpha = .28;
        for (let i = 0; i < 7; i++) p.fillRect(-w * .36, -h * .22 + i * h * .083, w * (.45 + .27 * chance(seed * 9 + i)), h * .026);
        p.globalAlpha = 1; if (falls == null) { p.save(); p.translate(w * .2, h * .34); p.rotate(-.14); const s = comes(t, falls ?? .9 + n * step + .7, .2); p.globalAlpha = s; p.scale(2 - s, 2 - s); p.strokeStyle = look.a; p.lineWidth = 3; p.beginPath(); p.roundRect(-w * .16, -h * .055, w * .32, h * .11, 6); p.stroke(); words(p, "OK", 0, h * .03, h * .085, look.a); p.restore(); }
        disc(p, 0, -h / 2 + 5, 7, look.a, 2); p.restore();
      };
      sheet(0, .5 + n * step, null); for (let i = n - 1; i >= 0; i--) sheet(i + 1, .4 + i * step, .4 + i * step + step * .95);
      const size = wide ? min(art.w * .74, art.h * .5, 380) : min(art.w * .52, art.h * .62), nods = Array.from({ length: n }, (_, i) => sin(part(t, .4 + i * step + step * .8, .35) * PI)).reduce((a, b) => a + b, 0), rest = comes(t, 1.1 + n * step, .4);
      staff(p, lead, wide ? min(x + w / 2 + size * .26, art.x + art.w - size * .5) : room.w - size * .46, foot + (1 - comes(t, .15, .7)) * size, size, { gx: -.9 * (1 - rest * .9), gy: -.2, hit: min(1, nods * .6), blink: blinks(life, 7) });
    }
  },
  shelf: {
    ends: 4.6, class: "right",
    draw(p, room, { t, life }, look, { draws, lead: extra }) {
      const { art, foot, wide } = room, rows = wide ? 5 : 4, w = wide ? min(art.w * .92, 520) : room.w, x = wide ? art.x + 16 : 0, y = wide ? 24 : art.y + 6, h = foot - y, row = h / rows, drop = (1 - comes(t, .05, .8)) * h;
      box(p, x, y - drop, w, h + 20, wide ? 10 : 0, look.ledge, 6); const dark = "rgba(0,0,0,.34)", colours = [look.a, look.b, look.fg, look.hi];
      for (let r = 0; r < rows; r++) {
        const top = y + r * row + 10 - drop, floorAt = y + (r + 1) * row - 5 - drop; p.fillStyle = dark; p.fillRect(x + 10, top, w - 20, row - 16); let at = x + 13, i = 0;
        while (at < x + w - 22) { const seed = r * 50 + i, thick = 9 + chance(seed) * 11, tall = (row - 22) * (.66 + .32 * chance(seed + 5)), come = comes(t, .5 + (r * 8 + i) * .022, .35); if (come > 0) { box(p, at, floorAt - tall * come, min(thick, x + w - 13 - at), tall * come, 2, colours[floor(chance(seed + 2) * 3.4) % 4], 0); p.fillStyle = "rgba(255,240,210,.35)"; p.fillRect(at + 2, floorAt - tall * come + tall * .16, thick - 4, 2); } at += thick + 1.6; i++; }
      }
      const size = min(art.w * (wide ? .56 : .5), h * .6, 330), cx = wide ? x + w / 2 : room.w / 2, plate = min(size * .92, 300), high = plate * .44, up = (1 - comes(t, 1.5, .5)) * 60, reads = t < 2.6 ? sin(t * 5) * .6 : 0;
      staff(p, extra, cx, foot + (1 - comes(t, .4, .7)) * size, size, { gx: reads, gy: .3 * (1 - comes(t, 3, .4)), blink: blinks(life, 8) });
      p.globalAlpha = comes(t, 1.5, .4); box(p, cx - plate / 2, foot - high + up, plate, high, 8, "#f6e9cf", 6); stitch(p, cx - plate / 2, foot - high + up, plate, high, 8, "#c79a4a", 6);
      const target = Number(String(draws.plate).replace(/\D/g, "")); words(p, Math.round(target * goes(t, 1.6, 1.5)).toLocaleString("en-GB"), cx, foot - high * .38 + up, high * .56, "#17120d"); words(p, draws.under ?? "", cx, foot - high * .17 + up, high * .15, "#17120d", "center", "sans"); p.globalAlpha = 1;
    }
  },
  pile: {
    ends: 5,
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, n = min(60, draws.n), size = min(art.w * .72, art.h * .68, 420), x = art.x + art.w / 2, tag = clamp(size * .3, 54, 104) * (n > 24 ? .72 : 1), high = tag * .46, per = max(3, floor(art.w * .96 / (tag * .92)));
      const put = (i: number) => { const row = floor(i / per), k = i % per, offset = k - (per - 1) / 2; return { x: x + offset * tag * .92 + (row % 2 ? tag * .3 : 0) + (chance(i) - .5) * tag * .2, y: foot - high * .42 - row * high * .8 - abs(offset) * high * .12, turn: (chance(i + 30) - .5) * .5 }; };
      let hit = 0, last = 0; const one = (i: number) => .5 + 3.4 * (1 - (1 - i / n) ** 1.6);
      for (let i = 0; i < n; i++) { const v = part(t, one(i) + .32, .22); hit = max(hit, sin(v * PI)); if (v > 0) last = i; }
      staff(p, lead, x, foot + (1 - comes(t, .1, .7)) * size, size, { hit: hit * .7, blink: max(blinks(life, 9), hit > .7 ? 1 : 0), gy: t < 4.4 ? -.7 : 0, gx: t < 4.4 ? (chance(last + 3) - .5) * 1.4 : 0 });
      const label = (at: { x: number; y: number; turn: number }, fall: number) => { p.save(); p.translate(at.x, at.y - (1 - fall) * (art.h + 120)); p.rotate(at.turn * (2 - fall)); box(p, -tag / 2, -high / 2, tag, high, high * .3, look.b, 3); words(p, draws.mark, 0, high * .19, high * .66, inkOn(look.b)); p.restore(); };
      for (let i = 0; i < n - 1; i++) { const v = part(t, one(i), .4); if (v > 0) label(put(i), v * v); }
      const v = part(t, 4.1, .45); if (v > 0) label({ x: x + size * .06, y: foot - size * .93, turn: -.2 }, v * v); void wide;
    }
  },
  towers: {
    ends: 4.6,
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, half = art.w / 2, small = min(half * .8, art.h * .46, 250), room_ = art.h - 54, blocks = min(draws.a, 150), columns = max(1, ceil(sqrt(blocks / 13))), rows = ceil(blocks / columns), side = min(58, room_ / rows, half * .42 / columns), left = art.x + half * .66, right = art.x + half * 1.42, plate = (x: number, y: number, n: string, under: string, show: number) => { p.globalAlpha = show; const w = max(76, n.length * 26 + 32); box(p, x - w / 2, y - 48, w, 48, 6, "#fff8ea", 4); words(p, n, x, y - 19, 30, "#17120d"); words(p, under, x, y - 6, 12, "#17120d", "center", "sans"); p.globalAlpha = 1; };
      const tower = (x: number, n: number, from: number, length: number, colour: string) => { let top = foot; for (let i = 0; i < n; i++) { const v = part(t, from + length * i / n, .28); if (v <= 0) break; const row = floor(i / columns), y = foot - (row + 1) * side; box(p, x - columns * side / 2 + i % columns * side + 1, y - (1 - v) ** 2 * 70, side - 2, side - 2, 4, colour, 1); top = min(top, y); } return top; };
      staff(p, lead, art.x + half * (wide ? .2 : .2), foot + (1 - comes(t, .1, .7)) * small, small * (wide ? .8 : .72), { gx: .8 * (1 - comes(t, 3.6, .3)), gy: -.9 * goes(t, .6, 2) * (1 - comes(t, 3.6, .3)), blink: blinks(life, 10), hit: t > .5 && t < 2.9 ? max(0, sin(t * 14)) * .4 : 0 });
      const top = tower(left, blocks, .5, 2.3, look.a); if (t > .5) plate(left, top - 6, floor(draws.a * part(t, .5, 2.55)).toLocaleString("en-GB"), draws.labels[0], comes(t, .5, .3));
      const come = comes(t, .3, .7); person(p, right, foot + (1 - come) * small * 1.2, small, { gx: -.8 * (1 - comes(t, 3.7, .4)), gy: -.5 * goes(t, .6, 2) * (1 - comes(t, 3.7, .4)), blink: blinks(life, 11) });
      const own = tower(right, min(draws.b, 6), 3, .3, look.b); void own; plate(right, foot - small * 1.03, draws.b.toLocaleString("en-GB"), draws.labels[1], comes(t, 3, .4));
    }
  },
  calendar: {
    ends: 5.2, class: "right",
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, h = min(art.h * (wide ? .74 : .74), art.w * (wide ? .66 : .5) * 1.15), w = h / 1.15, x = art.x + (wide ? 34 : 24) + w / 2, y = art.y + (wide ? art.h * .04 : 10) + h / 2 - (1 - comes(t, .2, .7)) * (art.h + h), n: number = draws.n, count = floor(1 + (n - 1) * goes(t, .8, 3)), going = t > .8 && t < 3.8;
      p.save(); p.translate(x, y); box(p, -w / 2, -h / 2, w, h, 10, look.b, 7); box(p, -w / 2, -h / 2, w, h * .2, 10, look.a, 0); for (const at of [-.28, .28]) disc(p, w * at, -h * .4, h * .03, look.bg);
      words(p, String(count), 0, h * (n > 99 ? .25 : .29), h * (n > 99 ? .42 : .56), "#17120d"); words(p, count === 1 ? "day" : "days", 0, h * .42, h * .085, "#17120d", "center", "sans"); p.restore();
      if (going) for (let i = 0; i < 9; i++) { const v = part(t, .8 + i * .31, .75); if (v <= 0 || v >= 1) continue; p.save(); p.translate(x + (chance(i) - .2) * w * 1.1 * v, y + h * .1 + v * v * room.h * .9); p.rotate((chance(i + 4) - .5) * 3 * v); p.globalAlpha = 1 - v * .4; box(p, -w / 2, -h * .3, w, h * .7, 8, look.b, 4); words(p, String(max(1, floor(n * i / 9))), 0, h * .2, h * (n > 99 ? .4 : .5), "#17120d"); p.restore(); }
      const size = min(art.w * (wide ? .62 : .54), art.h * (wide ? .56 : .6), 420), wait = comes(t, 4, .5);
      staff(p, lead, wide ? min(x + w * .5 + size * .1, art.x + art.w - size * .42) : room.w - size * .47, foot + (1 - comes(t, .3, .7)) * size, size, { gx: -.85 * (1 - wait), gy: -.4 * (1 - wait), blink: max(blinks(life, 12), going && t % 1 < .1 ? 1 : 0) });
    }
  },
  clock: {
    ends: 5,
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { art, foot, wide } = room, size = min(art.w * .74, art.h * (wide ? .6 : .62), 420), r = min(art.w * .2, art.h * .2, 110), y = max(art.y + r + 6, foot - size * .98 - r * (wide ? 1.2 : .7)), left = art.x + art.w * .24, right = art.x + art.w * .76, run = goes(t, .8, 3), hours = draws.hours * run, sun = 9 + hours;
      const day = clamp(sin((sun % 24 - 6) / 12 * PI) * 2.4 + .4), sky = (a: number[], b: number[]) => `rgb(${a.map((v, i) => Math.round(mix(v, b[i], day))).join(",")})`;
      const glow = p.createRadialGradient(art.x + art.w / 2, foot - size * .4, 0, art.x + art.w / 2, foot - size * .4, size); glow.addColorStop(0, `rgba(240,160,60,${.42 * (1 - day * .6)})`); glow.addColorStop(1, "rgba(240,160,60,0)"); p.fillStyle = glow; p.fillRect(0, 0, room.w, foot);
      const pop = comes(t, .3, .6), s = r * 1.9; p.globalAlpha = pop; box(p, right - s / 2 - 7, y - s / 2 - 7, s + 14, s + 14, 9, "#a5652f", 5); p.save(); p.beginPath(); p.rect(right - s / 2, y - s / 2, s, s); p.clip(); p.fillStyle = sky([14, 22, 58], [143, 192, 255]); p.fillRect(right - s / 2, y - s / 2, s, s);
      const turn = (sun % 24 - 6) / 12 * PI; disc(p, right - cos(turn) * s * .42, y + s * .3 - sin(turn) * s * .55, s * .12, "#ffcf3a"); disc(p, right + cos(turn) * s * .42, y + s * .3 + sin(turn) * s * .55, s * .1, "#f0ead8"); p.restore(); p.fillStyle = "#a5652f"; p.fillRect(right - 2.5, y - s / 2, 5, s); p.fillRect(right - s / 2, y - 2.5, s, 5);
      disc(p, left, y, r + 7, "#a5652f", 5); disc(p, left, y, r, look.a); p.strokeStyle = "#17120d"; p.lineCap = "round"; for (let i = 0; i < 12; i++) { const a = i / 12 * TAU; p.lineWidth = i % 3 ? 1.6 : 3; p.beginPath(); p.moveTo(left + sin(a) * r * .84, y - cos(a) * r * .84); p.lineTo(left + sin(a) * r * .92, y - cos(a) * r * .92); p.stroke(); }
      for (const [turns, long, thick, colour] of [[sun / 12, .5, 5, "#17120d"], [sun % 1, .76, 3, "#17120d"]] as const) { p.lineWidth = thick; p.strokeStyle = colour; p.beginPath(); p.moveTo(left, y); p.lineTo(left + sin(turns * TAU) * r * long, y - cos(turns * TAU) * r * long); p.stroke(); } disc(p, left, y, 5, "#c0203f"); p.globalAlpha = 1;
      staff(p, lead, art.x + art.w / 2, foot + (1 - comes(t, .1, .7)) * size, size, { blink: t < 3.9 ? 0 : blinks(life, 13), gx: 0, gy: .15 });
    }
  },
  /** Two months, and the letters that one job got in each. */
  crowd: {
    ends: 4.8,
    draw(p, room, { t, life }, look, { draws, lead, all }) {
      const { art, foot, wide } = room, half = art.w / 2, size = min(half * .82, art.h * (wide ? .5 : .52), 300), pair = [lead, all.find((who) => who.character !== lead.character) ?? all[0]], plate = max(38, size * .2);
      for (const side of [0, 1]) {
        const x = art.x + half * (side + .5), many = min(24, max(1, Math.round(Number(String(draws.counts[side]).replace(/,/g, ""))))), starts = .6 + side * 1.7, step = 1.4 / many, wideLetter = size * .34, landed = part(t, starts, 1.5), show = comes(t, .1 + side * .15, .7);
        staff(p, pair[side], x, foot + (1 - show) * size * 1.1, size, { gy: -.6 * (1 - comes(t, 4, .4)), gx: (side ? -.5 : .5) * comes(t, 4, .4), hit: landed > 0 && landed < 1 ? abs(sin(landed * many * PI)) * .5 : 0, blink: blinks(life, 30 + side) });
        for (let i = 0; i < many; i++) { const v = part(t, starts + i * step, .35); if (v <= 0) continue; const row = floor(i / 3), tall = min(size * .11, (foot - art.y - size - 20) / ceil(many / 3)); letter(p, x + (i % 3 - 1) * wideLetter * .82 + (chance(i + side * 50) - .5) * 8, foot - size * .95 - row * tall - (1 - v * v) * art.h, wideLetter, (chance(i + 9 + side * 50) - .5) * .5, look.a); }
        const w = min(half * .9, max(96, size * .62)), up = foot - plate - 8; p.globalAlpha = comes(t, starts + 1.2, .3); box(p, x - w / 2, up, w, plate + 8, 8, "#fff8ea", 4); words(p, draws.counts[side], x, up + plate * .66, plate * .68, "#17120d"); words(p, draws.labels[side], x, up + plate * .98, 12.5, "#17120d", "center", "sans"); p.globalAlpha = 1;
      }
    }
  },
  /** An office at night. One window lights up for each of the staff at work. */
  windows: {
    ends: 4.8, class: "right",
    draw(p, room, { t, life }, look, { draws, all, extra }) {
      const { art, foot, wide } = room, n: number = draws.n, w = wide ? min(art.w * .86, 560) : room.w - 48, x = art.x + (art.w - w) / 2, top = wide ? max(24, art.y) : art.y + 8, h = foot - top, cast = [...all, extra];
      const spare = max(n + 3, ceil(n * 1.35)), { size: side, columns } = tiles(spare, w - 28, h - 34, 150), rows = floor((h - 30) / side), left = x + (w - columns * side) / 2, rise = (1 - comes(t, .1, .8)) * h;
      box(p, x, top + rise, w, h + 20, 10, inkOn(look.bg) === "#17120d" ? "#2b2140" : "#120b22", 7); stitch(p, x, top + rise, w, h + 40, 10, look.stitch, 7, 1.6);
      const cells = columns * rows, order = Array.from({ length: cells }, (_, i) => i).sort((a, b) => chance(a + 13) - chance(b + 13)), lit = new Map(order.slice(0, n).map((i, k) => [i, k]));
      for (let i = 0; i < cells; i++) {
        const k = lit.get(i), s = side * .8, cx = left + (i % columns + .5) * side, cy = top + rise + 22 + (floor(i / columns) + .5) * side, on = k == null ? 0 : comes(t, .9 + k * 2.4 / n, .16);
        box(p, cx - s / 2, cy - s / 2, s, s, 4, "#3a2f5c", 0); if (on <= 0) continue;
        p.globalAlpha = on; box(p, cx - s / 2, cy - s / 2, s, s, 4, "#ffcf6a", 0); p.save(); p.beginPath(); p.roundRect(cx - s / 2, cy - s / 2, s, s, 4); p.clip(); staff(p, cast[k! % cast.length], cx, cy + s / 2 + (1 - on) * s * .4, s * .82, { shadow: false, gx: sin(life * .9 + k!) * .5, gy: .35, blink: blinks(life, k! + 60) }); p.restore(); p.globalAlpha = 1;
      }
    }
  },
  /** One bar for each day. The sun comes up over the highest. */
  skyline: {
    ends: 4.8, class: "whole",
    draw(p, room, { t, life }, look, { draws, lead }) {
      const { foot, w, wide } = room, days: number[] = draws.days, y = room.art.y + (wide ? 10 : 0), high = foot - y - 26, most = max(...days), side = wide ? 40 : 14, step = (w - side * 2) / days.length, best: number = draws.best, tall = high * (wide ? .74 : .66), at = side + (best + .5) * step, r = min(tall * .2, wide ? 90 : 56);
      const up = goes(t, 2, 1.2); if (up > 0) disc(p, at, foot - tall * up - r * .35 * up, r * min(1, up * 1.6), inkOn(look.bg) === "#17120d" ? look.hi : "#ffcf3a", 4);
      days.forEach((n, i) => { const grown = comes(t, .3 + i * 1.3 / days.length, .5); if (n) box(p, side + i * step + step * .1, foot - tall * n / most * grown, step * .8, tall * n / most * grown + 8, min(5, step * .2), i === best ? look.a : look.b, 2); });
      const size = min(tall * .34, wide ? 170 : 96), beside = best > days.length / 2 ? -1 : 1, x = clamp(at + beside * (r + size * .7), size * .6, w - size * .6);
      staff(p, lead, x, foot + (1 - comes(t, 2.6, .6)) * size * 1.2, size, { gx: -beside * .8, gy: -.8, blink: blinks(life, 15) });
      p.globalAlpha = comes(t, 2.9, .4); const label = `${best + 1} ${draws.name}`; box(p, clamp(at - 34, 8, w - 76), foot - 30, 68, 24, 6, "#fff8ea", 3); words(p, label, clamp(at, 42, w - 42), foot - 13, 14, "#17120d", "center", "sans"); p.globalAlpha = 1;
    }
  },
  /** A paper, a stamp, and that was the whole job. */
  stamp: {
    ends: 3.6,
    draw(p, room, { t, life }, look, { lead }) {
      const { art, foot, wide } = room, size = min(art.w * .66, art.h * .62, 400), x = art.x + art.w / 2, w = min(art.w * .74, size * 1.3), h = w * .5, y = foot - h * .42, down = part(t, 1.3, .2) ** 2, lift = goes(t, 1.7, .5), hit = sin(part(t, 1.48, .35) * PI);
      staff(p, lead, x, foot - h * .5 + (1 - comes(t, .1, .7)) * (size + h), size, { gy: .8 - .8 * comes(t, 2.4, .4), hit, blink: max(blinks(life, 16), t > 1.46 && t < 1.62 ? 1 : 0) });
      p.save(); p.translate(x, y + (1 - comes(t, .3, .6)) * h * 2); p.rotate(-.025); box(p, -w / 2, -h / 2, w, h, 5, "#fffaf0", 6); p.fillStyle = "#17120d"; p.globalAlpha = .2; for (let i = 0; i < 4; i++) p.fillRect(-w * .42, -h * .32 + i * h * .17, w * (.3 + .16 * chance(i + 3)), h * .05); p.globalAlpha = 1;
      if (t > 1.5) { p.save(); p.translate(w * .22, 0); p.rotate(-.13); p.strokeStyle = p.fillStyle = look.a; p.lineWidth = 3.5; const sw = w * .4, sh = h * .46; p.beginPath(); p.roundRect(-sw / 2, -sh / 2, sw, sh, 7); p.stroke(); words(p, "Done", 0, sh * .24, sh * .72, look.a); p.restore(); } p.restore();
      const block = w * .32, top = y - h * .34 - (1 - down) * size * .9 - lift * size * 1.5; if (lift < 1 && t > .7) { p.save(); p.globalAlpha = comes(t, .7, .3) * (1 - lift); p.translate(x + w * .22, top); box(p, -block * .16, -block * .95, block * .32, block * .7, 6, look.b, 4); disc(p, 0, -block * 1, block * .24, look.b, 4); box(p, -block / 2, -block * .32, block, block * .4, 7, look.b, 5); p.restore(); } void wide;
    }
  },
  type: {
    ends: 5,
    draw(p, room, { t, life }, look, { draws }) {
      const { art, foot, wide } = room, h = min(art.h * (wide ? .88 : .87), art.w * (wide ? 1.02 : .82)), w = h * .84, x = art.x + art.w / 2, swing = (1 - comes(t, 1.2, 1.4)) * .09 * cos(part(t, .9, 1.7) * PI * 2.5), y = foot - h * (wide ? .56 : .53) - (1 - comes(t, .3, .8)) * (art.h + h), edge = w * .085;
      p.save(); p.translate(x, y - h * .5); p.rotate(swing); p.translate(0, h * .5); p.strokeStyle = look.ledge; p.lineWidth = 2; p.beginPath(); p.moveTo(-w * .3, -h * .46); p.lineTo(0, -h * .56); p.lineTo(w * .3, -h * .46); p.stroke(); disc(p, 0, -h * .56, 5, "#17120d");
      box(p, -w / 2, -h * .46, w, h * .94, 8, "#b5792d", 9); stitch(p, -w / 2, -h * .46, w, h * .94, 8, "#f3cf7a", 6, 1.4); const iw = w - edge * 2, ih = h * .94 - edge * 2; p.save(); p.beginPath(); p.rect(-iw / 2, -h * .46 + edge, iw, ih); p.clip(); p.fillStyle = cloth(p, look.a); p.fillRect(-iw / 2, -h * .46 + edge, iw, ih);
      const glow = p.createRadialGradient(0, 0, 0, 0, 0, iw * .75); glow.addColorStop(0, "rgba(255,240,200,.32)"); glow.addColorStop(1, "rgba(255,240,200,0)"); p.fillStyle = glow; p.fillRect(-iw / 2, -h * .46, iw, h);
      const pick = clamp(part(t, 3.2, .5)) * (1 - comes(t, 4.3, .4)); person(p, 0, h * .48 - edge, min(iw * .92, ih * .84), { gx: -.75 * pick, gy: 0, blink: max(blinks(life, 14), t > 2.6 && t < 2.76 ? 1 : 0) }); p.restore();
      const pw = w * .56, ph = h * .1; box(p, -pw / 2, h * .48 - ph * .72, pw, ph, 5, "#f3cf7a", 3); words(p, draws.plate, 0, h * .48 - ph * .72 + ph * .68, ph * .52, "#3a220a"); p.restore();
    }
  },
  end: {
    ends: 3, class: "over",
    draw(p, room, { t, life }, look, { all, month, cheer }) {
      const cast = [...all, ...month.extras.map(([character, eyes, colour]) => ({ character, eyes, colour }))]; let k = 0;
      room.at(".q"); for (const el of ["0", "1", "2", "3", "4", "5", "you"]) {
        let at; try { at = room.at(`[data-tile="${el}"]`); } catch { continue; } const who = cast[k++ % cast.length], size = min(at.h * .86, at.w * (room.wide ? .44 : el === "you" ? .3 : .38), 190), show = comes(t, .5 + k * .1, .6);
        if (show <= 0) continue; p.save(); p.beginPath(); p.roundRect(at.x, at.y, at.w, at.h, 12); p.clip(); const x = at.x + at.w - size * .54, foot = at.y + at.h + (1 - show) * size * 1.2;
        if (el === "you") { person(p, x, foot, size * 1.02, { gx: -.5, blink: blinks(life, 20) }); k--; } else staff(p, who, x, foot, size, { gx: -.5, blink: blinks(life, k + 20), hit: sin(clamp((life - cheer - k * .06) / .5) * PI) }); p.restore();
      }
      const last = room.at("[data-last]"), size = room.wide ? min(last.h * .72, last.w * .26, 170) : min(last.h * .42, last.w * .25), n = min(6, cast.length); p.save(); p.beginPath(); p.roundRect(last.x, last.y, last.w, last.h, 12); p.clip();
      for (let i = n - 1; i >= 0; i--) { const back = i % 2, x = last.x + last.w * (room.wide ? .46 : .1) + size * .4 + i * (last.w * (room.wide ? .54 : .9) - size * .9) / max(1, n - 1); staff(p, cast[(i + 4) % cast.length], x, last.y + last.h - back * size * .24 + (1 - comes(t, 1.2 + i * .07, .6)) * last.h * 1.3 - sin(clamp((life - cheer - i * .06) / .5) * PI) * size * .16, size, { blink: max(blinks(life, i + 40), life - cheer > .8 && life - cheer < .96 ? 1 : 0) }); }
      p.restore(); void both;
    }
  },
};
