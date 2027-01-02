import {
  blinks,
  both,
  box,
  comes,
  fitted,
  goes,
  mix,
  part,
  person,
  stitch,
  stirs,
  type Who,
  clamp,
} from "@wrapped/draw";
import {
  face,
  GOLD,
  GREEN,
  INK,
  PAPER,
  rises,
  sheet,
  thing,
  type Face,
  type Scene,
  says,
  above,
} from "../felt";
const { sin, cos, min, max, abs, PI } = Math;

export const DIRECTOR: Who = {
  character: "director",
  eyes: "round",
  colour: "colour-3",
};
export const PRESS: Who = {
  character: "press",
  eyes: "skeptic",
  colour: "colour-4",
};
export const JESTER: Who = {
  character: "jester",
  eyes: "round",
  colour: "colour-1",
};
export const SCENES = {
  /** A card is put together from its parts. */
  sewing: {
    ends: 4.6,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const h = min(art.h * (wide ? 0.66 : 0.74), art.w * 1.02),
        w = h * 0.74,
        x = art.x + art.w * (wide ? 0.36 : 0.42),
        y = foot - h * 0.5 - art.h * 0.05,
        size = min(art.w * 0.38, art.h * 0.46, 340),
        sway = sin(stirs(life) * 1.1) * 0.012,
        come = comes(t, 0.1, 0.7);
      p.save();
      p.translate(x, y + (1 - come) * (art.h + h));
      p.rotate(-0.05 + sway);
      box(p, -w / 2, -h / 2, w, h, w * 0.05, PAPER, 9);
      stitch(p, -w / 2, -h / 2, w, h, w * 0.05, "#cdb98f", w * 0.03, 2);
      const fly = (i: number, px: number, py: number, draw: () => void) => {
        const v = both(part(t, 0.9 + i * 0.65, 0.6));
        if (v <= 0) return;
        p.save();
        p.translate(
          mix(w * 1.3, px, v),
          mix(-h * 0.5, py, v) - sin(v * PI) * h * 0.2,
        );
        p.rotate((1 - v) * 1.6);
        p.scale(1 + sin(v * PI) * 0.2, 1 + sin(v * PI) * 0.2);
        draw();
        p.restore();
      };
      fly(0, 0, -h * 0.385, () =>
        fitted(p, "Which home?", 0, 0, w * 0.74, h * 0.12, INK),
      );
      fly(1, 0, -h * 0.13, () => {
        box(p, -w * 0.4, -h * 0.17, w * 0.8, h * 0.34, w * 0.03, "#8fd0ee", 2);
        thing(p, "house", 0, h * 0.005, h * 0.3);
      });
      fly(2, -w * 0.2, h * 0.16, () => {
        box(p, -w * 0.19, -h * 0.075, w * 0.38, h * 0.15, 6, GOLD, 2);
        fitted(p, "€1,150", 0, 0, w * 0.31, h * 0.09, INK);
      });
      fly(3, w * 0.21, h * 0.16, () => {
        box(p, -w * 0.18, -h * 0.075, w * 0.36, h * 0.15, 6, "#cfe3c0", 2);
        fitted(p, "8 min walk", 0, 0, w * 0.3, h * 0.07, INK);
      });
      fly(4, 0, h * 0.35, () => {
        box(p, -w * 0.4, -h * 0.075, w * 0.8, h * 0.15, h * 0.075, GREEN, 4);
        fitted(p, "Take it", 0, 0, w * 0.5, h * 0.09, PAPER);
      });
      p.restore();
      const busy = t > 0.9 && t < 4.2;
      rises(
        p,
        DIRECTOR,
        art.x + art.w - size * (wide ? 0.48 : 0.44),
        foot,
        size,
        t,
        0.2,
        {
          gx: busy ? -0.7 : -0.6 * (1 - comes(t, 4.4, 0.4)),
          gy: busy ? sin(t * 4) * 0.5 - 0.3 : 0,
          hit:
            max(
              ...[0, 1, 2, 3, 4].map((i) =>
                sin(part(t, 1.4 + i * 0.65, 0.3) * PI),
              ),
            ) * 0.7,
          blink: blinks(life, 4),
        },
      );
      void look;
    },
  },
  /** One long text becomes three flats that a person can compare. */
  flats: {
    ends: 5,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const me = min(art.w * 0.24, art.h * 0.5, 290),
        room = art.w - me * 1.1 - (wide ? 40 : 6),
        h = min(art.h * 0.86, (room / 3) * 1.5),
        w = min(h * 0.72, room / 3 - 6),
        gap = min(w * 0.14, 26),
        mid = art.x + (wide ? 20 : 4) + room / 2,
        y = foot - h / 2 - (wide ? 16 : 12),
        px = art.x + art.w - me * 0.56,
        open = goes(t, 1.7, 0.7),
        pick = comes(t, 4, 0.4);
      if (open < 1) {
        const tall = min(art.h * 0.98, h * 1.2);
        p.save();
        p.globalAlpha = 1 - part(open, 0.5, 0.5);
        sheet(
          p,
          mid,
          foot - tall * comes(t, 0.2, 0.7) - 8,
          w * 1.1,
          tall,
          "Flats",
        );
        p.restore();
      }
      ["€980", "€1,150", "€1,240"].forEach((rent, i) => {
        const v = part(t, 1.8 + i * 0.16, 0.7);
        if (v <= 0) return;
        const e = both(v),
          up = i === 1 ? pick : 0;
        p.save();
        p.translate(
          mix(mid, mid + (i - 1) * (w + gap), e),
          y - sin(v * PI) * h * 0.2 - up * h * 0.05,
        );
        p.rotate((i - 1) * 0.035 * e + (1 - e) * 0.5);
        p.scale(mix(0.5, 1 + up * 0.05, e), mix(0.5, 1 + up * 0.05, e));
        face(p, "flat", w, h, rent, i);
        if (up) thing(p, "check", w * 0.4, -h * 0.42, w * 0.34 * up, -0.1);
        p.restore();
      });
      person(p, px, foot + (1 - comes(t, 0.1, 0.6)) * me, me, {
        gx:
          t < 1.8
            ? -0.7
            : -0.85 +
              0.35 * sin(t * 2.4) * (t < 4 ? 1 : 0) +
              0.85 * comes(t, 4.7, 0.4),
        gy: -0.3 * (1 - comes(t, 4.7, 0.4)),
        blink: max(blinks(life, 3), sin(part(t, 1.2, 0.3) * PI)),
      });
    },
  },
  /** The same card, with another thing on it each time. */
  faces: {
    ends: 6.2,
    class: "right",
    draw(p, { art, foot, wide }, { t, life }, look) {
      const kinds: Face[] = ["text", "film", "chart", "choice", "post"],
        h = min(art.h * (wide ? 0.6 : 0.66), art.w * 0.94),
        w = h * 0.76,
        x = art.x + art.w * (wide ? 0.42 : 0.37),
        size = min(art.w * 0.46, art.h * 0.46, 340),
        y = foot - h / 2 - art.h * 0.1;
      let now = 0,
        turn = 0;
      for (let i = 1; i < kinds.length; i++) {
        const v = goes(t, 0.9 + i * 0.95, 0.45);
        now += v > 0.5 ? 1 : 0;
        if (v > 0 && v < 1) turn = v;
      }
      const come = comes(t, 0.1, 0.7),
        cy = y - (1 - come) * (art.h + h);
      for (const k of [-0.3, 0.3]) {
        p.strokeStyle = look.ledge;
        p.lineWidth = 4;
        p.beginPath();
        p.moveTo(x + w * k, cy - h * 0.48);
        p.lineTo(x + w * k, wide ? -40 : art.y);
        p.stroke();
      }
      p.save();
      p.translate(x, cy);
      p.rotate(sin(stirs(life)) * 0.01);
      p.scale(max(0.03, abs(cos(turn * PI))), 1);
      face(p, kinds[now], w, h);
      p.restore();
      rises(p, JESTER, art.x + art.w - size * 0.5, foot, size, t, 0.2, {
        gx: -0.7 * (1 - comes(t, 5.9, 0.4)),
        gy: -0.5 * (1 - comes(t, 5.9, 0.4)),
        hit: sin(turn * PI) * 0.8,
        blink: max(blinks(life, 4), turn > 0.3 && turn < 0.7 ? 1 : 0),
      });
    },
  },
  /** A sheet goes from one reader to the next. */
  readers: {
    ends: 6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.3, art.h * 0.5, 340),
        spots = (wide ? [0.17, 0.5, 0.83] : [0.17, 0.5, 0.83]).map(
          (f) => art.x + art.w * f,
        ),
        w = min(size * 0.74, art.h * 0.36),
        h = w * 1.25,
        top = foot - size - h * 0.58,
        goesAt = [0.6, 2, 3.5],
        from = [-0.2, ...[0.17, 0.5, 0.83]].map((f) => art.x + art.w * f);
      const who = [PRESS, DIRECTOR];
      who.forEach((one, i) =>
        rises(p, one, spots[i], foot, size, t, 0.1 + i * 0.12, {
          gy: t > goesAt[i] + 0.4 && t < goesAt[i + 1] ? -0.8 : 0,
          gx:
            t < goesAt[i]
              ? -0.6
              : t > goesAt[i + 1]
                ? 0.7 * (1 - comes(t, 5.4, 0.4))
                : 0,
          hit: sin(part(t, goesAt[i] + 0.95, 0.35) * PI) * 0.8,
          blink: blinks(life, i + 4),
        }),
      );
      person(
        p,
        spots[2],
        foot + (1 - comes(t, 0.35, 0.6)) * size,
        size * 0.94,
        {
          gx: t < 3.6 ? -0.7 : 0,
          gy: t > 3.6 && t < 5.2 ? -0.8 : 0,
          blink: max(blinks(life, 3), sin(part(t, 4.7, 0.3) * PI)),
        },
      );
      let x = from[0],
        lift = 0;
      goesAt.forEach((when, i) => {
        const v = both(part(t, when, 0.65));
        if (v > 0) {
          x = mix(from[i], from[i + 1], v);
          lift = sin(v * PI);
        }
      });
      const y = top - lift * size * 0.08 + sin(stirs(life) * 1.6) * 3;
      if (t > 0.6) {
        p.save();
        p.translate(x, y);
        p.rotate(lift * 0.16);
        face(p, "post", w, h);
        [
          ["Facts", "#2a5ba0"],
          ["Taste", "#9a6620"],
          ["Yes", GREEN],
        ].forEach(([label, colour], i) => {
          const s = comes(t, goesAt[i] + 0.95, 0.22);
          if (s <= 0) return;
          p.save();
          p.translate(w * [-0.3, 0.3, 0.02][i], h * [-0.36, -0.06, 0.34][i]);
          p.rotate([-0.16, 0.14, -0.06][i]);
          p.globalAlpha *= s;
          p.scale(2 - s, 2 - s);
          box(p, -w * 0.24, -h * 0.085, w * 0.48, h * 0.17, 6, colour, 3);
          stitch(
            p,
            -w * 0.24,
            -h * 0.085,
            w * 0.48,
            h * 0.17,
            6,
            "#fff3e2aa",
            3,
            1.2,
          );
          fitted(p, label, 0, 0, w * 0.38, h * 0.12, PAPER);
          p.restore();
        });
        p.restore();
      }
    },
  },
  /** The person asks for photos once. The next cards come with them. */
  learns: {
    ends: 6.4,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.32, art.h * 0.6, 380),
        ox = art.x + art.w * (wide ? 0.15 : 0.17),
        px = art.x + art.w * (wide ? 0.86 : 0.83),
        x = art.x + art.w * 0.5,
        h = min(art.h * 0.9, art.w * (wide ? 0.36 : 0.46)),
        w = h * 0.74,
        y = foot - h * 0.5 - 10,
        turn = goes(t, 1.9, 0.5),
        nexts = [3.1, 4.5],
        asks = comes(t, 0.9, 0.35) * (1 - goes(t, 2.9, 0.3)),
        nod = max(...nexts.map((when) => sin(part(t, when + 0.5, 0.4) * PI)));
      above(p, foot, () => {
        const card = (
          from: number,
          to: number,
          kind: Face,
          i: number,
          name: string,
        ) => {
          const inn = comes(t, from, 0.55),
            away = goes(t, to, 0.5);
          if (inn <= 0 || away >= 1) return;
          p.save();
          p.translate(
            mix(ox + size * 0.2, x, inn) + away * 30,
            y + (1 - inn) * h * 0.5 - away * (art.h + h),
          );
          p.rotate(away * 0.2 + sin(stirs(life) + i) * 0.008);
          p.scale(inn * (i ? 1 : max(0.03, abs(cos(turn * PI)))), inn);
          face(p, kind, w, h, name, i);
          p.restore();
        };
        card(0.2, nexts[0], turn > 0.5 ? "flat" : "text", 0, "€980");
        card(nexts[0] + 0.15, nexts[1], "flat", 1, "€1,150");
        card(nexts[1] + 0.15, 99, "flat", 2, "€1,240");
        const sure = comes(t, 5.5, 0.4);
        if (sure)
          thing(p, "check", x + w * 0.46, y - h * 0.46, w * 0.34 * sure);
      });
      rises(p, DIRECTOR, ox, foot, size, t, 0.1, {
        gx: 0.7 * (1 - comes(t, 6, 0.4)),
        hit:
          max(
            sin(part(t, 1.8, 0.4) * PI),
            ...nexts.map((when) => sin(part(t, when + 0.1, 0.35) * PI)),
          ) * 0.7,
        blink: blinks(life, 4),
      });
      person(
        p,
        px,
        foot + (1 - comes(t, 0.2, 0.6)) * size * 0.94,
        size * 0.94,
        { gx: -0.7 * (1 - comes(t, 6, 0.4)), blink: max(blinks(life, 3), nod) },
      );
      const bw = min(size * 0.95, 300),
        bh = clamp(size * 0.27, 38, 80);
      says(
        p,
        "Photos, please",
        clamp(px, art.x, art.x + art.w - bw / 2 - 8),
        foot - size - 14,
        bw,
        bh,
        asks,
        px,
      );
    },
  },
} satisfies Record<string, Scene>;
