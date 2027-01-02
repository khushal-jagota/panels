import type { Look } from "@wrapped/looks";
import {
  blinks,
  both,
  box,
  chance,
  clamp,
  cloth,
  comes,
  disc,
  fitted,
  goes,
  mix,
  out,
  part,
  person,
  staff,
  stitch,
  stirs,
  TAU,
  words,
  type Who,
} from "@wrapped/draw";
import {
  above,
  BLUE,
  GOLD,
  GREEN,
  INK,
  PAPER,
  RED,
  rises,
  thing,
  zzz,
  type Scene,
  type Thing,
} from "../felt";
const { floor, sin, cos, min, max, abs, PI } = Math;

export const OWL: Who = { character: "owl", eyes: "round", colour: "colour-6" };
export const GHOST: Who = {
  character: "ghost",
  eyes: "round",
  colour: "colour-14",
};
export const RACER: Who = {
  character: "racer",
  eyes: "stern",
  colour: "colour-3",
};
export const WIZARD: Who = {
  character: "wizard",
  eyes: "skeptic",
  colour: "colour-8",
};
export const SCENES = {
  /** The person sleeps, and the staff go past with their work. */
  night: {
    ends: 2.4,
    band: true,
    draw(p, { art, foot, wide, w: full }, { t, life }, look) {
      const size = min(art.w * 0.28, art.h * 0.46, 260),
        bw = min(art.w * 0.62, art.h * 1.15, 620),
        bh = bw * 0.24,
        x = art.x + art.w * (wide ? 0.66 : 0.58),
        left = x - bw / 2,
        head = bw * 0.33,
        staffs = [OWL, RACER, GHOST, WIZARD],
        lane = foot - art.h * 0.0;
      disc(
        p,
        art.x + art.w * (wide ? 0.9 : 0.86),
        art.y + art.h * 0.13,
        min(art.w * 0.1, 62),
        PAPER,
        4,
      );
      for (let i = 0; i < 16; i++) {
        p.save();
        p.globalAlpha =
          0.35 + 0.55 * abs(sin(stirs(life) * (0.6 + chance(i)) + i));
        disc(
          p,
          chance(i + 3) * full,
          art.y + chance(i + 40) * art.h * 0.42,
          2.2 + chance(i + 9) * 2,
          GOLD,
        );
        p.restore();
      }
      above(p, foot, () => {
        const span = full + size * 2;
        staffs.forEach((who, i) => {
          const go = ((life * 62 + (i * span) / 4 + span * 0.2) % span) - size,
            step = abs(sin(life * 7 + i * 2));
          staff(
            p,
            who,
            go,
            lane +
              size * 0.06 -
              step * 7 +
              (1 - comes(t, 0.2, 0.7)) * size * 1.2,
            size,
            {
              gx: 0.8,
              tilt: sin(life * 7 + i * 2) * 0.03,
              blink: blinks(life, i + 4),
            },
          );
          thing(
            p,
            (["letter", "chart", "web", "calendar"] as Thing[])[i],
            go + size * 0.1,
            lane -
              size * 1.16 -
              step * 9 +
              (1 - comes(t, 0.2, 0.7)) * size * 1.6,
            size * 0.46,
            sin(life * 3 + i) * 0.08,
          );
        });
      });
      const down = (1 - comes(t, 0.1, 0.7)) * (bh * 3);
      box(p, left - 12, foot - bh * 2.15 + down, 24, bh * 2.3, 9, "#7a4a20", 5);
      box(
        p,
        left + 6,
        foot - bh * 1.34 + down,
        head * 1.1,
        bh * 0.6,
        bh * 0.28,
        PAPER,
        4,
      );
      above(p, foot, () => {
        p.save();
        p.translate(left + head * 0.62, foot - bh * 0.86 + down);
        p.rotate(-0.5);
        person(p, 0, head * 0.44, head * 0.98, { blink: 1 });
        p.restore();
        const breath = sin(stirs(life) * 1.5) * bh * 0.04;
        box(
          p,
          left + head * 0.78,
          foot - bh * 1.12 - breath + down,
          bw - head * 0.78,
          bh * 1.3 + breath,
          bh * 0.4,
          look.a,
          6,
        );
        stitch(
          p,
          left + head * 0.78,
          foot - bh * 1.12 - breath + down,
          bw - head * 0.78,
          bh * 1.5,
          bh * 0.4,
          GOLD,
          10,
          2,
        );
        box(
          p,
          left + head * 0.72,
          foot - bh * 1.16 - breath + down,
          head * 0.44,
          bh * 1.3,
          bh * 0.2,
          PAPER,
          3,
        );
      });
      box(
        p,
        left + bw - 8,
        foot - bh * 1.5 + down,
        20,
        bh * 1.6,
        8,
        "#7a4a20",
        5,
      );
      zzz(
        p,
        left + head * 0.9,
        foot - bh * 1.9 + down,
        bw * 0.44,
        life,
        look.fg,
      );
    },
  },
  /** For the poster: a house cut open. The person sleeps upstairs, and the staff are in full view below. */
  night_house: {
    ends: 2.4,
    band: true,
    draw(p, { art, foot, wide, w: full }, { t, life }, look) {
      const size = min(art.w * 0.31, art.h * 0.32),
        floor_ = foot - size * 1.72,
        bw = min(art.w * 0.74, art.h * 0.9),
        bh = bw * 0.22,
        left = art.x + art.w * 0.5 - bw / 2,
        head = bw * 0.31,
        cast = [OWL, RACER, WIZARD],
        things: Thing[] = ["letter", "chart", "web"];
      disc(
        p,
        art.x + art.w * 0.86,
        art.y + art.h * 0.07,
        min(art.w * 0.085, 52),
        PAPER,
        4,
      );
      for (let i = 0; i < 16; i++) {
        p.save();
        p.globalAlpha =
          0.35 + 0.55 * abs(sin(stirs(life) * (0.6 + chance(i)) + i));
        disc(
          p,
          chance(i + 3) * full,
          art.y + chance(i + 40) * art.h * 0.3,
          2.2 + chance(i + 9) * 2,
          GOLD,
        );
        p.restore();
      }
      p.save();
      p.fillStyle = cloth(p, "#f2b84b");
      p.fillRect(0, floor_, full, foot - floor_);
      p.restore();
      box(p, left - 12, floor_ - bh * 2.1, 22, bh * 2.1, 9, "#7a4a20", 5);
      box(
        p,
        left + 6,
        floor_ - bh * 1.3,
        head * 1.1,
        bh * 0.6,
        bh * 0.28,
        PAPER,
        4,
      );
      above(p, floor_, () => {
        p.save();
        p.translate(left + head * 0.62, floor_ - bh * 0.86);
        p.rotate(-0.5);
        person(p, 0, head * 0.44, head * 0.98, { blink: 1 });
        p.restore();
        const breath = sin(stirs(life) * 1.5) * bh * 0.04;
        box(
          p,
          left + head * 0.78,
          floor_ - bh * 1.12 - breath,
          bw - head * 0.78,
          bh * 1.3,
          bh * 0.4,
          look.a,
          6,
        );
        stitch(
          p,
          left + head * 0.78,
          floor_ - bh * 1.12 - breath,
          bw - head * 0.78,
          bh * 1.5,
          bh * 0.4,
          GOLD,
          10,
          2,
        );
        box(
          p,
          left + head * 0.72,
          floor_ - bh * 1.16 - breath,
          head * 0.44,
          bh * 1.3,
          bh * 0.2,
          PAPER,
          3,
        );
      });
      box(p, left + bw - 8, floor_ - bh * 1.45, 20, bh * 1.45, 8, "#7a4a20", 5);
      zzz(p, left + head * 0.9, floor_ - bh * 1.8, bw * 0.44, life, look.fg);
      box(p, -20, floor_ - 4, full + 40, 15, 4, "#7a4a20", 5);
      cast.forEach((who, i) => {
        const x = art.x + art.w * (0.18 + 0.32 * i),
          up = comes(t, 0.2 + i * 0.1, 0.5);
        staff(p, who, x, foot + (1 - up) * size * 1.2, size, {
          gx: [0.5, 0, -0.5][i],
          blink: blinks(life, i + 4),
        });
        thing(
          p,
          things[i],
          x,
          foot - size * 1.27 + sin(life * 2 + i) * 3,
          size * 0.42 * up,
          [-0.08, 0.05, 0.08][i],
        );
      });
      void wide;
    },
  },
  /** A cuckoo clock. At eight, the owl comes out with the work. */
  clock: {
    ends: 6.4,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const w = min(art.w * 0.74, art.h * 0.6, 470),
        x = art.x + art.w * 0.5,
        h = w * 1.02,
        y = foot - h - art.h * 0.1,
        r = w * 0.27,
        cy = y + h * 0.66,
        door = y + h * 0.2,
        dw = w * 0.3;
      const hours = [6, 8, 8 + 12 * 1, 8 + 12],
        first = goes(t, 0.8, 1),
        second = goes(t, 3.5, 1.3),
        time = mix(mix(4.5, 8, first), 20, second),
        open =
          comes(t, 1.8, 0.3) * (1 - goes(t, 3, 0.35)) + comes(t, 4.85, 0.3),
        out_ =
          comes(t, 1.9, 0.4) * (1 - goes(t, 2.9, 0.35)) + comes(t, 4.95, 0.4);
      void hours;
      const come = comes(t, 0.1, 0.7);
      p.save();
      p.translate(0, -(1 - come) * (y + h + 80));
      const swing = sin(stirs(life) * 2.6) * 0.28;
      p.save();
      p.translate(x, y + h * 0.96);
      p.rotate(swing);
      box(p, -4, 0, 8, art.h * 0.16, 3, "#5d3a12", 2);
      disc(p, 0, art.h * 0.16, w * 0.07, GOLD, 4);
      p.restore();
      box(
        p,
        x - w * 0.4,
        y + h * 0.1,
        w * 0.8,
        h * 0.9,
        w * 0.05,
        "#9a6620",
        8,
      );
      stitch(
        p,
        x - w * 0.4,
        y + h * 0.1,
        w * 0.8,
        h * 0.9,
        w * 0.05,
        "#f0cf96",
        10,
        2,
      );
      p.fillStyle = "rgba(8,4,12,.25)";
      p.beginPath();
      p.moveTo(x - w * 0.54, y + h * 0.19);
      p.lineTo(x, y - h * 0.1);
      p.lineTo(x + w * 0.54, y + h * 0.19);
      p.fill();
      p.fillStyle = cloth(p, look.a);
      p.beginPath();
      p.moveTo(x - w * 0.54, y + h * 0.16);
      p.lineTo(x, y - h * 0.14);
      p.lineTo(x + w * 0.54, y + h * 0.16);
      p.fill();
      box(p, x - dw / 2, door, dw, dw * 0.86, dw * 0.2, "#2a1a12", 0);
      disc(p, x, cy, r * 1.12, "#5d3a12", 4);
      disc(p, x, cy, r, PAPER);
      for (let i = 0; i < 12; i++)
        disc(
          p,
          x + sin((i * TAU) / 12) * r * 0.8,
          cy - cos((i * TAU) / 12) * r * 0.8,
          i % 3 ? r * 0.035 : r * 0.07,
          i === 8 ? RED : INK,
        );
      p.lineCap = "round";
      p.strokeStyle = INK;
      for (const [a, l, wd] of [
        [(time * TAU) / 12, 0.48, 0.1],
        [time * TAU, 0.7, 0.065],
      ]) {
        p.lineWidth = r * wd;
        p.beginPath();
        p.moveTo(x, cy);
        p.lineTo(x + sin(a) * r * l, cy - cos(a) * r * l);
        p.stroke();
      }
      disc(p, x, cy, r * 0.09, RED);
      if (out_ > 0) {
        const s = dw * mix(0.7, 1.65, out_),
          hop = abs(sin(life * 6)) * 4 * out_;
        staff(p, OWL, x, door + dw * 0.92 + out_ * dw * 0.22 - hop, s, {
          blink: blinks(life, 4),
          hit: sin(out_ * PI) * 0.8,
          shadow: out_ > 0.6,
        });
        thing(
          p,
          second > 0.5 ? "chart" : "letter",
          x + dw * 1.3 * out_,
          door + dw * 0.3 - hop,
          dw * 0.95 * out_,
          0.1 + sin(life * 2) * 0.05,
        );
      }
      for (const side of [-1, 1]) {
        p.save();
        p.translate(x + (side * dw) / 2, door);
        p.scale(side * -mix(1, -0.45, min(1, open)), 1);
        box(p, 0, 0, dw / 2, dw * 0.86, 5, RED, 2);
        p.restore();
      }
      p.restore();
      void wide;
    },
  },
  /** Letters go by under a lamp. One of them matters. */
  watch: {
    ends: 5.6,
    band: true,
    draw(p, { art, foot, wide, w: full }, { t, life }, look) {
      const size = min(art.w * 0.36, art.h * 0.7, 400),
        wx = art.x + art.w * (wide ? 0.78 : 0.78),
        lamp = art.x + art.w * (wide ? 0.59 : 0.36),
        belt = foot - art.h * 0.16,
        s = min(art.h * 0.24, art.w * 0.17, 130),
        gap = s * 1.5,
        hot = 4,
        arrive = 3.1,
        stop = full * 0.5 * 0 + min(t, arrive) * gap * 1.45,
        head = lamp - hot * gap * -1 - arrive * gap * 1.45;
      above(p, belt + art.h * 0.07, () => {});
      const on = comes(t, 0.4, 0.4),
        found = comes(t, arrive, 0.25);
      p.save();
      p.globalAlpha = on * (0.3 + 0.2 * found);
      const glow = p.createLinearGradient(0, art.y, 0, belt);
      glow.addColorStop(0, found ? RED : GOLD);
      glow.addColorStop(1, (found ? RED : GOLD) + "40");
      p.fillStyle = glow;
      p.beginPath();
      p.moveTo(lamp - 12, art.y + art.h * 0.14);
      p.lineTo(lamp + 12, art.y + art.h * 0.14);
      p.lineTo(lamp + s * 0.95, belt);
      p.lineTo(lamp - s * 0.95, belt);
      p.fill();
      p.restore();
      p.strokeStyle = look.stitch;
      p.lineWidth = 4;
      p.beginPath();
      p.moveTo(lamp, wide ? -50 : art.y);
      p.lineTo(lamp, art.y + art.h * 0.08);
      p.stroke();
      box(
        p,
        lamp - s * 0.34,
        art.y + art.h * 0.05,
        s * 0.68,
        art.h * 0.1,
        12,
        look.b,
        4,
      );
      for (let i = -4; i < 9; i++) {
        const x = head + stop - i * gap + 0;
        const me = i === hot;
        const bump = me ? found : 0;
        if (x < -s || (x > wx - size * 0.5 && !me)) {
          if (x > wx - size * 0.42) continue;
        }
        thing(
          p,
          me
            ? "letter"
            : (["letter", "web", "letter", "calendar"] as Thing[])[
                ((i % 4) + 4) % 4
              ],
          x,
          belt -
            s * 0.36 -
            bump * s * 0.42 -
            (me ? sin(stirs(life) * 5) * 3 * found : 0),
          s * (1 + bump * 0.3),
          (chance(i + 9) - 0.5) * 0.12,
        );
        if (me && found) {
          disc(p, x + s * 0.5, belt - s * 1.16, s * 0.2 * found, RED, 3);
          words(p, "!", x + s * 0.5, belt - s * 1.06, s * 0.28 * found, PAPER);
        }
      }
      box(p, -20, belt, full + 40, art.h * 0.055, 8, "#2a2a33", 5);
      for (let i = 0; i < 30; i++)
        disc(
          p,
          ((i * 54 + stop) % (full + 60)) - 30,
          belt + art.h * 0.0275,
          art.h * 0.014,
          look.stitch,
        );
      for (const f of [0.14, 0.5, 0.9])
        box(
          p,
          art.x + art.w * f,
          belt + art.h * 0.055,
          16,
          art.h * 0.14,
          3,
          "#2a2a33",
          0,
        );
      const awake = t > arrive + 0.2,
        hop = sin(part(t, arrive + 0.15, 0.5) * PI);
      rises(p, GHOST, wx, foot - hop * size * 0.1, size, t, 0.15, {
        blink: awake ? blinks(life, 4) : 1,
        hit: hop,
        gx: -0.8 * (1 - comes(t, 5.2, 0.4)),
      });
      if (!awake)
        zzz(p, wx + size * 0.2, foot - size * 0.9, size * 0.7, life, look.fg);
    },
  },
  /** The wizard reads each letter and puts it on one side. */
  judge: {
    ends: 6,
    band: true,
    draw(
      p,
      { art, foot, wide },
      { t, life },
      look: Look & { words?: string[] },
    ) {
      const size = min(art.w * 0.36, art.h * 0.68, 380),
        x = art.x + art.w * 0.5,
        bw = min(art.w * 0.29, 330),
        bh = art.h * 0.27,
        lx = art.x + art.w * (wide ? 0.2 : 0.16),
        rx = art.x + art.w * (wide ? 0.8 : 0.84),
        s = min(size * 0.34, bw * 0.5),
        list = [0, 1, 0, 0, 1, 0, 1],
        step = 0.72;
      let gaze = 0,
        nod = 0;
      const at = (i: number) => 0.5 + i * step;
      list.forEach((angry, i) => {
        const v = part(t, at(i) + 0.3, 0.5);
        if (v > 0 && v < 1) gaze = angry ? 0.9 : -0.9;
        nod = max(nod, sin(part(t, at(i) + 0.15, 0.3) * PI));
      });
      rises(p, WIZARD, x, foot, size, t, 0.1, {
        gx: gaze,
        gy: t < 5.4 && !gaze ? -0.8 : 0,
        hit: nod * 0.5,
        blink: blinks(life, 4),
      });
      list.forEach((angry, i) => {
        const fall = part(t, at(i) - 0.3, 0.5),
          v = part(t, at(i) + 0.25, 0.55),
          e = both(v),
          to = angry ? rx : lx,
          rank = list.slice(0, i).filter((o) => o === angry).length,
          n = list.filter((o) => o === angry).length;
        if (fall <= 0) return;
        const tx = to + (rank - (n - 1) / 2) * bw * 0.2,
          ty = foot - bh * 0.98 - (rank % 2) * s * 0.1,
          sx = x,
          sy = foot - size - s * 0.5;
        p.save();
        p.globalAlpha = min(1, fall * 4);
        p.translate(
          mix(sx, tx, e),
          mix(mix(min(art.y + s * 0.6, sy), sy, out(fall)), ty, e) -
            sin(v * PI) * size * 0.22,
        );
        p.rotate(
          (chance(i) - 0.5) * 0.4 * e + sin(v * PI) * (angry ? 0.7 : -0.7),
        );
        thing(p, "letter", 0, 0, s);
        if (v > 0.05) {
          disc(p, 0, s * 0.06, s * 0.15, angry ? RED : GREEN, 1);
          p.strokeStyle = PAPER;
          p.lineWidth = s * 0.025;
          p.lineCap = "round";
          for (const k of [-1, 1])
            disc(p, k * s * 0.05, s * 0.03, s * 0.018, PAPER);
          p.beginPath();
          p.arc(
            0,
            angry ? s * 0.13 : s * 0.065,
            s * 0.05,
            angry ? PI * 1.15 : 0.15 * PI,
            angry ? PI * 1.85 : 0.85 * PI,
          );
          p.stroke();
        }
        p.restore();
      });
      [
        [lx, look.words?.[0] ?? "Waits for you", GREEN],
        [rx, look.words?.[1] ?? "Right now", RED],
      ].forEach(([bx, label, colour]) => {
        const up = (1 - comes(t, 0.2, 0.6)) * bh * 1.4,
          X = bx as number;
        box(
          p,
          X - bw / 2,
          foot - bh + up,
          bw,
          bh + 20,
          12,
          colour as string,
          6,
        );
        stitch(
          p,
          X - bw / 2,
          foot - bh + up,
          bw,
          bh + 40,
          12,
          "#fff3e2aa",
          8,
          1.6,
        );
        fitted(
          p,
          label as string,
          X,
          foot - bh * 0.5 + up,
          bw * 0.8,
          bh * 0.4,
          PAPER,
        );
      });
      const glow = comes(t, 5.5, 0.4);
      if (glow) {
        p.save();
        p.translate(rx, foot - bh - s * 1.35);
        p.rotate(sin(stirs(life) * 7) * 0.14 * glow);
        thing(p, "bell", 0, 0, s * 0.95 * glow);
        p.restore();
      }
    },
  },
  /** One domino sets off the next. */
  chain: {
    ends: 5.6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const labels: [string, string][] = [
          ["A bug report", RED],
          ["Your Manager", "#4a2566"],
          ["A Worker", BLUE],
          ["Your yes", GREEN],
        ],
        n = 4,
        size = min(art.w * 0.22, art.h * 0.52, 280),
        room = art.w - size * 0.7,
        h = min(art.h * 0.74, (room / n) * 1.16),
        th = h * 0.16,
        gap = min(room / n, h * 0.96),
        x0 = art.x + (wide ? art.w * 0.03 : 8) + th,
        when = (i: number) => 1.1 + i * 0.62,
        LAST = n - 1;
      staff(
        p,
        RACER,
        art.x + art.w - size * 0.52,
        foot +
          (1 - comes(t, 0.2, 0.6)) * size * 1.2 -
          abs(sin(part(t, when(LAST) + 0.5, 0.8) * PI * 2)) * size * 0.12,
        size,
        {
          gx: -0.8 * (1 - comes(t, 5, 0.4)),
          blink: blinks(life, 4),
          hit: sin(part(t, when(LAST) + 0.4, 0.4) * PI),
        },
      );
      labels.forEach(([label, colour], i) => {
        const up = comes(t, 0.1 + i * 0.1, 0.5),
          f = part(t, when(i), 0.55),
          fall = f * f * (i === LAST ? 0 : 1.12),
          wob = i === LAST ? sin(part(t, when(i), 0.5) * PI * 3) * 0.05 : 0,
          x = x0 + i * gap;
        p.save();
        p.translate(x + th, foot + (1 - up) * h * 1.3);
        p.rotate(min(fall, 1.12) + wob);
        const W = h * 0.62;
        box(p, -th, -h, th, h, th * 0.3, colour, 5);
        stitch(p, -th, -h, th, h, th * 0.3, "#fff3e2aa", 4, 1.2);
        p.restore();
        void W;
      });
      labels.forEach(([label, colour], i) => {
        const lit = comes(t, i ? when(i) - 0.05 : 0.5, 0.35),
          w = min(gap * (wide ? 0.94 : 1.5), 250),
          th2 = clamp(w * 0.28, 24, 56);
        if (lit <= 0) return;
        const x = min(
            x0 + i * gap - th * 0.4 + w / 2,
            art.x + art.w - w / 2 - 4,
          ),
          y = foot - h - th2 * 0.9 - (i % 2 && !wide ? th2 * 1.25 : 0);
        p.save();
        p.translate(x, y);
        p.scale(lit, lit);
        box(p, -w / 2, -th2 / 2, w, th2, th2 * 0.25, colour, 4);
        fitted(p, label, 0, 0, w * 0.86, th2 * 0.66, PAPER);
        p.restore();
      });
      const done = comes(t, when(LAST) + 0.5, 0.4);
      if (done)
        thing(
          p,
          "check",
          x0 + LAST * gap + th * 0.5,
          foot - h * 0.5,
          h * 0.42 * done,
          sin(stirs(life) * 2) * 0.06,
        );
    },
  },
  /** For the poster: a whole night of work, and each piece sets off the next one. */
  night_work: {
    ends: 7,
    band: true,
    draw(p, { art, foot }, { t, life }) {
      const labels: [string, string][] = [
          ["Site down", RED],
          ["Bug found", "#4a2566"],
          ["Fix written", BLUE],
          ["Tests pass", "#1d5a5c"],
          ["Replies ready", "#7a1f33"],
          ["Your yes", GREEN],
        ],
        n = labels.length,
        LAST = n - 1,
        size = min(art.w * 0.25, art.h * 0.4, 280),
        x0 = art.x + art.w * 0.07,
        gap = (art.w - size * 0.98 - art.w * 0.07) / LAST,
        h = min(art.h * 0.44, gap * 2.3),
        th = h * 0.15,
        when = (i: number) => 1.1 + i * 0.5;
      labels.forEach(([, colour], i) => {
        const up = comes(t, 0.1 + i * 0.08, 0.5),
          f = part(t, when(i), 0.5),
          lean =
            i === LAST
              ? 0
              : Math.asin(min(0.98, (gap - th * 0.8) / h)) +
                (LAST - 1 - i) * 0.09;
        p.save();
        p.translate(x0 + i * gap + th / 2, foot + (1 - up) * h * 1.3);
        p.rotate(f * f * lean);
        box(p, -th, -h, th, h, th * 0.3, colour, 5);
        stitch(p, -th, -h, th, h, th * 0.3, "#fff3e2aa", 4, 1.2);
        p.restore();
      });
      const w = art.w * 0.3,
        high = w * 0.29,
        top = foot - h - high * 4.1;
      labels.forEach(([label, colour], i) => {
        const lit = comes(t, when(i), 0.35);
        if (!lit) return;
        p.save();
        p.translate(
          art.x + art.w * (0.18 + 0.32 * (i % 3)),
          top + floor(i / 3) * high * 1.35,
        );
        p.scale(lit, lit);
        box(p, -w / 2, -high / 2, w, high, high * 0.25, colour, 4);
        stitch(p, -w / 2, -high / 2, w, high, high * 0.25, "#fff3e2aa", 4, 1.2);
        fitted(p, label, 0, 0, w * 0.84, high * 0.62, PAPER);
        p.restore();
      });
      staff(
        p,
        RACER,
        art.x + art.w - size * 0.5,
        foot + (1 - comes(t, 0.2, 0.6)) * size * 1.2,
        size,
        { gx: -0.6, blink: blinks(life, 4) },
      );
      const done = comes(t, when(LAST) + 0.4, 0.4);
      if (done)
        thing(p, "check", x0 + LAST * gap, foot - h * 0.78, h * 0.36 * done, 0);
    },
  },
  /** The Manager sleeps in the middle. Around it stand the things that can wake it. */
  triggers: {
    ends: 6.6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const size = min(art.w * (wide ? 0.3 : 0.38), art.h * 0.6, 360),
        x = art.x + art.w * 0.5,
        bw = wide ? min(art.w * 0.25, 290) : art.w * 0.44,
        bh = clamp(art.h * 0.17, 46, 96),
        step = 0.78,
        first = 1;
      const signs: [string, Thing, string][] = [
        ["A price drops", "tag", "#9a4a12"],
        ["A bill comes in", "letter", BLUE],
        ["Work gets stuck", "bell", "#4a2566"],
        ["A bug report", "chat", RED],
        ["A test fails", "web", "#1d5a5c"],
        ["It is Monday", "calendar", GREEN],
      ];
      const spots = wide
        ? [
            [0.14, 0.18],
            [0.14, 0.5],
            [0.14, 0.82],
            [0.86, 0.18],
            [0.86, 0.5],
            [0.86, 0.82],
          ]
        : [
            [0.24, 0.13],
            [0.76, 0.13],
            [0.24, 0.31],
            [0.76, 0.31],
            [0.24, 0.49],
            [0.76, 0.49],
          ];
      let hop = 0,
        gx = 0,
        gy = 0;
      signs.forEach((_, i) => {
        const v = part(t, first + i * step, 0.6);
        hop = max(hop, sin(v * PI));
        if (v > 0 && v < 1) {
          gx = spots[i][0] < 0.5 ? -0.8 : 0.8;
          gy = (spots[i][1] - 0.5) * (wide ? 1.2 : 0) - (wide ? 0 : 0.8);
        }
      });
      rises(p, OWL, x, foot - hop * size * 0.06, size, t, 0.1, {
        blink: hop > 0.08 || t > first + 6 * step ? blinks(life, 4) : 1,
        gx,
        gy,
        hit: hop * 0.5,
      });
      if (t > 0.7 && t < first)
        zzz(p, x + size * 0.25, foot - size * 0.85, size * 0.7, life, look.fg);
      signs.forEach(([label, kind, colour], i) => {
        const come = comes(t, 0.2 + i * 0.07, 0.45),
          rings = sin(part(t, first + i * step, 0.6) * PI);
        if (!come) return;
        p.save();
        p.translate(art.x + art.w * spots[i][0], art.y + art.h * spots[i][1]);
        p.rotate(sin(t * 42) * 0.035 * rings);
        p.scale(come * (1 + rings * 0.1), come * (1 + rings * 0.1));
        box(p, -bw / 2, -bh / 2, bw, bh, bh * 0.2, colour, 4);
        stitch(p, -bw / 2, -bh / 2, bw, bh, bh * 0.2, "#fff3e2aa", 5, 1.4);
        thing(p, kind, -bw / 2 + bh * 0.56, 0, bh * 0.74, sin(life + i) * 0.06);
        p.translate(bh * 0.46, 0);
        fitted(p, label, 0, 0, bw - bh * 1.3, bh * 0.62, PAPER);
        p.restore();
      });
    },
  },
} satisfies Record<string, Scene>;
