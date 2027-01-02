import {
  blinks,
  both,
  box,
  clamp,
  cloth,
  comes,
  disc,
  fitted,
  goes,
  mix,
  part,
  person,
  staff,
  stitch,
  stirs,
  words,
  type Who,
} from "@wrapped/draw";
import {
  above,
  BLUE,
  face,
  GOLD,
  GREEN,
  INK,
  PAPER,
  phone,
  rises,
  thing,
  type Face,
  type Scene,
} from "../felt";
const { sin, min, max, abs, PI } = Math;

export const DIVER: Who = {
  character: "diver",
  eyes: "round",
  colour: "colour-gold",
};
export const DJ: Who = {
  character: "headphones",
  eyes: "deadpan",
  colour: "colour-1",
};
export const SUN: Who = {
  character: "flare",
  eyes: "round",
  colour: "colour-3",
};
export const BOSS: Who = {
  character: "centurion",
  eyes: "deadpan",
  colour: "colour-steel",
};
type Pen = Parameters<Scene["draw"]>[0];
const title = (p: Pen, text: string, w: number, y: number, size: number) =>
  fitted(p, text, 0, y, w * 0.8, size, INK);
export const SCENES = {
  /** They look out of a pocket of somebody's jeans. */
  pocket: {
    ends: 3.4,
    draw(p, { art, foot, wide, w: full }, { t, life }) {
      const w = min(art.w * 0.92, art.h * 0.92, 680),
        x = art.x + art.w * 0.5,
        top = foot - w * 0.5,
        size = w * 0.42,
        cast = [DJ, BOSS, DIVER, SUN],
        spots = [-0.3, -0.02, 0.27],
        jeans = "#2f5486",
        dark = "#1e3a63";
      p.save();
      p.beginPath();
      p.rect(0, 0, full, foot);
      p.clip();
      const l = wide ? x - w * 0.68 : -20,
        wd = wide ? w * 1.5 : full + 40;
      box(p, l, top - w * 0.1, wd, w, 18, dark, 0);
      for (const y of [0, 12]) {
        p.strokeStyle = GOLD;
        p.lineWidth = 2;
        p.setLineDash([9, 6]);
        p.beginPath();
        p.moveTo(l, top - w * 0.1 + 12 + y);
        p.lineTo(l + wd, top - w * 0.1 + 12 + y);
        p.stroke();
        p.setLineDash([]);
      }
      const pw = w * 0.9,
        px = x - pw / 2;
      p.save();
      p.beginPath();
      p.rect(0, 0, full, top + 14);
      p.rect(px + 4, 0, pw - 8, foot);
      p.clip();
      [3, 0, 2, 1].forEach((i) => {
        const up = comes(t, 0.5 + i * 0.22, 0.6),
          sx = i === 3 ? 0.12 : spots[i],
          back = i === 3;
        staff(
          p,
          cast[i],
          x + w * sx,
          top +
            size * (back ? 0.1 : 0.32) +
            (1 - up) * size * 1.3 +
            sin(stirs(life) * 1.8 + i * 1.7) * 5,
          size * (back ? 0.84 : 1),
          {
            blink: blinks(life, i + 3),
            gx: clamp(sin(life * 0.7 + i) * 1.1, -0.7, 0.7),
            tilt: sin(life * 1.1 + i) * 0.025,
            hit: sin(part(t, 0.8 + i * 0.22, 0.4) * PI) * 0.6,
          },
        );
      });
      p.restore();
      p.fillStyle = "rgba(8,4,12,.35)";
      p.beginPath();
      p.roundRect(px - 2, top + 8, pw + 8, w * 0.7, 20);
      p.fill();
      p.save();
      p.translate(px, top);
      p.fillStyle = cloth(p, jeans);
      p.beginPath();
      p.moveTo(0, 0);
      p.quadraticCurveTo(pw / 2, w * 0.06, pw, 0);
      p.lineTo(pw, w * 0.7);
      p.lineTo(0, w * 0.7);
      p.fill();
      p.strokeStyle = GOLD;
      p.lineWidth = 2.4;
      p.setLineDash([9, 6]);
      for (const d of [12, 24]) {
        p.beginPath();
        p.moveTo(d, d);
        p.quadraticCurveTo(pw / 2, w * 0.06 + d, pw - d, d);
        p.stroke();
        p.beginPath();
        p.moveTo(d, d);
        p.lineTo(d, w * 0.7);
        p.moveTo(pw - d, d);
        p.lineTo(pw - d, w * 0.7);
        p.stroke();
      }
      p.setLineDash([]);
      p.beginPath();
      p.moveTo(pw * 0.16, w * 0.24);
      p.quadraticCurveTo(pw * 0.36, w * 0.36, pw * 0.5, w * 0.22);
      p.quadraticCurveTo(pw * 0.64, w * 0.36, pw * 0.84, w * 0.24);
      p.stroke();
      p.restore();
      for (const s of [0, 1]) {
        disc(p, px + 18 + s * (pw - 36), top + 18, 10, "#c98a3a", 2);
        disc(p, px + 18 + s * (pw - 36), top + 18, 4, "#7a4a10");
      }
      p.restore();
    },
  },
  /** Cards on the phone. A press, and the next one comes. */
  queue: {
    ends: 5.6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const h = min(art.h * 1.12, art.w * 0.92, 680),
        x = art.x + art.w * (wide ? 0.46 : 0.42),
        y = foot - h * 0.36,
        me = min(art.w * 0.34, art.h * 0.68, 370),
        px = art.x + art.w * (wide ? 0.78 : 0.82),
        cast = [DIVER, SUN, DJ],
        presses = [1.5, 2.9, 4.3],
        names = ["The new menu", "Friday’s post", "Three homes"],
        kinds: Face[] = ["post", "film", "flat"];
      above(p, foot, () =>
        phone(p, x, y + (1 - comes(t, 0.05, 0.7)) * h, h, -0.05, (w, hh) => {
          title(p, "The Boss", w, -hh * 0.415, hh * 0.07);
          const cw = w * 0.84,
            ch = hh * 0.45,
            cy = -hh * 0.12;
          [2, 1, 0].forEach((i) => {
            const go = goes(t, presses[i] + 0.25, 0.5);
            if (go >= 1) return;
            const wait =
              max(
                0,
                presses.filter((when, k) => k < i && t > when + 0.4).length - i,
              ) * -1;
            p.save();
            p.translate(go * w * 1.3, cy + wait * 9);
            p.rotate(go * 0.35);
            p.scale(1 - wait * 0.05, 1 - wait * 0.05);
            face(p, kinds[i], cw, ch, "€1,150", i);
            p.restore();
          });
          const all = comes(t, presses[2] + 0.6, 0.5);
          if (all) {
            thing(p, "check", 0, cy, w * 0.5 * all);
            title(p, "All done", w, cy + w * 0.42, hh * 0.07 * all);
          }
          const now = presses.findIndex((when) => t < when + 0.6),
            down = presses.reduce(
              (sum, when) => sum + sin(part(t, when, 0.3) * PI),
              0,
            );
          if (now >= 0) {
            title(p, names[now], w, hh * 0.155, hh * 0.06);
            p.save();
            p.translate(0, hh * 0.245);
            p.scale(1 - down * 0.08, 1 - down * 0.08);
            box(p, -cw / 2, -hh * 0.045, cw, hh * 0.09, hh * 0.045, GREEN, 3);
            fitted(p, "Approve", 0, 0, cw * 0.6, hh * 0.055, PAPER);
            p.restore();
          }
        }),
      );
      person(p, px, foot + (1 - comes(t, 0.2, 0.6)) * me, me, {
        gx: -0.7 * (1 - comes(t, 5.2, 0.4)),
        gy: 0.2 * (1 - comes(t, 5.2, 0.4)),
        blink: max(
          blinks(life, 3),
          ...presses.map((when) => sin(part(t, when + 0.1, 0.25) * PI)),
        ),
      });
      if (wide)
        rises(p, cast[0], art.x + art.w * 0.15, foot, me * 0.86, t, 0.4, {
          gx: 0.7 * (1 - comes(t, 5.2, 0.4)),
          hit:
            max(...presses.map((when) => sin(part(t, when + 0.4, 0.35) * PI))) *
            0.8,
          blink: blinks(life, 4),
        });
      else above(p, foot, () => {});
    },
  },
  /** It stays still until somebody needs the person. */
  buzz: {
    ends: 5,
    class: "right",
    draw(p, { art, foot, wide }, { t, life }) {
      const h = min(art.h * (wide ? 0.84 : 1.05), art.w * 1.25, 740),
        x = art.x + art.w * (wide ? 0.48 : 0.42),
        y = foot - h * (wide ? 0.42 : 0.38),
        ring = t > 1.9 && t < 2.7 ? sin(t * 60) : 0,
        note = comes(t, 1.9, 0.45),
        size = min(art.w * 0.44, art.h * 0.46, 330);
      above(p, foot, () =>
        phone(
          p,
          x + ring * 4,
          y + (1 - comes(t, 0.05, 0.7)) * h,
          h,
          0.04 + ring * 0.012,
          (w, hh) => {
            p.fillStyle = cloth(p, "#10294f");
            p.fillRect(-w / 2, -hh / 2, w, hh);
            words(p, "9:41", 0, -hh * 0.27, hh * 0.13, PAPER);
            if (note) {
              const nw = w * 0.9,
                nh = hh * 0.17;
              p.save();
              p.translate(0, mix(-hh * 0.6, -hh * 0.09, note));
              box(p, -nw / 2, -nh / 2, nw, nh, 14, PAPER, 4);
              staff(p, BOSS, -nw * 0.36, nh * 0.42, nh * 0.8, {
                shadow: false,
              });
              words(
                p,
                "Which menu?",
                -nw * 0.2,
                -nh * 0.04,
                nh * 0.25,
                INK,
                "left",
              );
              words(
                p,
                "The Boss, in Slack",
                -nw * 0.2,
                nh * 0.26,
                nh * 0.17,
                "#6f6759",
                "left",
                "sans",
              );
              p.restore();
            }
          },
        ),
      );
      rises(p, BOSS, art.x + art.w - size * 0.46, foot, size, t, 1.5, {
        gx: -0.7 * (1 - comes(t, 4.4, 0.4)),
        hit: abs(ring) * 0.5,
        blink: blinks(life, 4),
      });
      if (ring)
        for (const s of [-1, 1])
          for (const k of [1, 2]) {
            p.strokeStyle = GOLD;
            p.lineWidth = 6;
            p.lineCap = "round";
            p.beginPath();
            p.arc(
              x + s * h * 0.2,
              y - h * 0.25,
              h * 0.07 * k,
              s > 0 ? -0.7 : PI - 0.7,
              s > 0 ? 0.7 : PI + 0.7,
            );
            p.stroke();
          }
    },
  },
  /** Three places to write, one Boss. */
  places: {
    ends: 5.4,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.4, art.h * 0.6, 370),
        x = art.x + art.w * 0.5,
        bw = min(art.w * 0.3, 300),
        bh = clamp(bw * 0.36, 42, 92),
        at = wide
          ? [
              [0.16, 0.62],
              [0.5, 0.1],
              [0.84, 0.62],
            ]
          : [
              [0.17, 0.3],
              [0.5, 0.1],
              [0.83, 0.3],
            ],
        names: [string, string][] = [
          ["Slack", "#7a3ba0"],
          ["The app", GREEN],
          ["Telegram", BLUE],
        ],
        sent = [1.3, 2.2, 3.1];
      const last = sent.reduce((n, when, i) => (t > when ? i : n), 0);
      rises(p, BOSS, x, foot, size, t, 0.1, {
        gx: [-0.8, 0, 0.8][last] * (1 - comes(t, 4.9, 0.4)),
        gy: -0.6 * (1 - comes(t, 4.9, 0.4)),
        hit:
          max(...sent.map((when) => sin(part(t, when + 0.55, 0.35) * PI))) *
          0.8,
        blink: blinks(life, 2),
      });
      names.forEach(([name, colour], i) => {
        const come = comes(t, 0.4 + i * 0.15, 0.45);
        if (!come) return;
        const bx = art.x + art.w * at[i][0],
          by = art.y + art.h * at[i][1] + bh * 0.3;
        p.save();
        p.translate(bx, by + sin(stirs(life) * 1.5 + i) * 4);
        p.scale(come, come);
        p.fillStyle = cloth(p, colour);
        p.beginPath();
        p.moveTo(-10, bh * 0.3);
        p.lineTo([24, 0, -24][i] * 1.2, bh * 0.86);
        p.lineTo(16, bh * 0.3);
        p.fill();
        box(p, -bw / 2, -bh / 2, bw, bh, bh * 0.36, colour, 5);
        stitch(p, -bw / 2, -bh / 2, bw, bh, bh * 0.36, "#fff3e2aa", 6, 1.5);
        fitted(p, name, 0, 0, bw * 0.74, bh * 0.62, PAPER);
        p.restore();
        const v = part(t, sent[i], 0.6);
        if (v > 0 && v < 1) {
          const e = both(v);
          thing(
            p,
            "letter",
            mix(bx, x, e),
            mix(by + bh * 0.4, foot - size * 0.62, e) -
              sin(v * PI) * art.h * 0.08,
            size * 0.26 * (1 - e * 0.4),
            sin(v * PI) * 0.5,
          );
        }
      });
    },
  },
} satisfies Record<string, Scene>;
