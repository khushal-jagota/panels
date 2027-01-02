import {
  clamp,
  blinks,
  both,
  box,
  chance,
  cloth,
  comes,
  fitted,
  goes,
  mix,
  out,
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
  cloud,
  GOLD,
  GREEN,
  INK,
  laptop,
  PAPER,
  phone,
  rises,
  thing,
  tower,
  zzz,
  type Scene,
  type Thing,
} from "../felt";
const { sin, min, max, abs, PI } = Math;

export const TERM: Who = {
  character: "terminal",
  eyes: "round",
  colour: "colour-4",
};
export const KETTLE: Who = {
  character: "kettle",
  eyes: "skeptic",
  colour: "colour-13",
};
export const WINGS: Who = {
  character: "wings",
  eyes: "round",
  colour: "colour-5",
};
type Pen = Parameters<Scene["draw"]>[0];
/** Lines of code, or the app that comes out of them. */
const code = (p: Pen, t: number) => (w: number, h: number) => {
  for (let i = 0; i < 6; i++) {
    const v = part(t, i * 0.22, 0.3);
    if (v > 0)
      box(
        p,
        -w * 0.4 + (i % 3) * w * 0.08,
        -h * 0.38 + i * h * 0.13,
        w * (0.3 + 0.3 * chance(i + 3)) * v,
        h * 0.06,
        3,
        [PAPER, GOLD, "#9fe0b0"][i % 3],
        0,
      );
  }
};
export const SCENES = {
  /** One sits at each computer. */
  three: {
    ends: 3,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const s = min(art.w * 0.3, art.h * 0.6, 360),
        spots = [0.18, 0.5, 0.82].map((f) => art.x + art.w * f),
        lift = art.h * 0.1,
        bob = sin(stirs(life) * 1.2) * 7;
      above(p, foot, () => {
        rises(p, TERM, spots[0], foot - s * 0.58, s * 0.72, t, 0.7, {
          blink: blinks(life, 3),
          gx: 0.5 * sin(life * 0.8),
        });
        tower(p, spots[0], foot + (1 - comes(t, 0.1, 0.6)) * s, s * 0.84, life);
        rises(p, KETTLE, spots[1], foot - s * 0.42, s * 0.78, t, 0.9, {
          blink: blinks(life, 4),
          gx: 0.5 * sin(life * 0.8 + 1),
          gy: 0.5,
        });
        laptop(
          p,
          spots[1],
          foot + (1 - comes(t, 0.25, 0.6)) * s,
          s * 0.92,
          comes(t, 0.7, 0.6),
          code(p, t - 1.4),
          "#17324f",
        );
      });
      const cy =
        foot - s * 0.52 - lift + bob + (1 - comes(t, 0.4, 0.7)) * -art.h * 1.4;
      staff(p, WINGS, spots[2], cy + s * 0.12, s * 0.74, {
        blink: blinks(life, 5),
        gx: 0.5 * sin(life * 0.8 + 2),
        shadow: false,
      });
      cloud(p, spots[2], cy + s * 0.12, s * 1.02);
      void wide;
    },
  },
  /** The server writes, and the Mac builds. */
  relay: {
    ends: 6.4,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const s = min(art.w * 0.3, art.h * 0.66, 380),
        a = art.x + art.w * (wide ? 0.17 : 0.17),
        b = art.x + art.w * (wide ? 0.56 : 0.55),
        c = art.x + art.w * (wide ? 0.87 : 0.87),
        n = 6,
        when = (i: number) => 0.9 + i * 0.42,
        got = part(t, when(0) + 0.6, n * 0.42),
        ready = comes(t, 4.5, 0.6),
        ph = s * 0.92;
      above(p, foot, () => {
        rises(p, TERM, a, foot - s * 0.64, s * 0.7, t, 0.3, {
          gx: 0.7 * (1 - comes(t, 5.8, 0.4)),
          hit: t < 3.8 ? abs(sin(t * 9)) * 0.2 : 0,
          blink: blinks(life, 3),
        });
        tower(p, a, foot + (1 - comes(t, 0.1, 0.6)) * s, s * 0.92, life);
        rises(p, KETTLE, b, foot - s * 0.5, s * 0.76, t, 0.45, {
          gx: t < 4.4 ? -0.7 : 0.8 * (1 - comes(t, 5.8, 0.4)),
          gy: 0.2,
          hit: sin(part(t, 4.3, 0.4) * PI),
          blink: blinks(life, 4),
        });
        laptop(
          p,
          b,
          foot + (1 - comes(t, 0.2, 0.6)) * s,
          s * 1.06,
          1,
          (w, h) => {
            if (ready < 0.5) {
              box(
                p,
                -w * 0.36,
                -h * 0.07,
                w * 0.72,
                h * 0.14,
                h * 0.07,
                "#0a1626",
                0,
              );
              box(
                p,
                -w * 0.36,
                -h * 0.07,
                max(h * 0.14, w * 0.72 * got),
                h * 0.14,
                h * 0.07,
                GOLD,
                0,
              );
              fitted(p, "Building", 0, -h * 0.24, w * 0.6, h * 0.18, PAPER);
            } else {
              thing(p, "check", 0, 0, h * 0.6 * ready);
            }
          },
          "#17324f",
        );
        for (let i = 0; i < n; i++) {
          const v = part(t, when(i), 0.65);
          if (v <= 0 || v >= 1) continue;
          const e = both(v),
            w = s * 0.28;
          p.save();
          p.translate(
            mix(a + s * 0.2, b, e),
            mix(foot - s * 0.6, foot - s * 0.36, e) - sin(v * PI) * s * 0.62,
          );
          p.rotate(chance(i) - 0.5 + v * 1.2);
          box(p, -w / 2, -w * 0.36, w, w * 0.72, 5, "#1c222d", 3);
          for (let k = 0; k < 3; k++)
            box(
              p,
              -w * 0.36 + k * w * 0.07,
              -w * 0.2 + k * w * 0.15,
              w * (0.3 + 0.2 * chance(i + k)),
              w * 0.07,
              2,
              [GOLD, PAPER, "#9fe0b0"][k],
              0,
            );
          p.restore();
        }
        if (ready > 0) {
          const e = out(part(t, 4.6, 0.7));
          phone(
            p,
            mix(b, c, e),
            foot - ph * 0.5 - 8 - sin(part(t, 4.6, 0.7) * PI) * s * 0.4,
            ph * (0.3 + 0.7 * e),
            (1 - e) * -0.8 + sin(stirs(life) * 1.6) * 0.02,
            (w, h) => {
              p.fillStyle = cloth(p, GOLD);
              p.fillRect(-w / 2, -h / 2, w, h);
              thing(p, "cup", 0, -h * 0.08, w * 0.62);
              fitted(p, "Café", 0, h * 0.26, w * 0.7, h * 0.14, INK);
            },
          );
        }
      });
    },
  },
  /** All of them write on one board. */
  board: {
    ends: 5.4,
    band: true,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const s = min(art.w * 0.17, art.h * 0.34, 210),
        w = min(art.w * (wide ? 0.46 : 0.7), 560),
        h = min(art.h * (wide ? 0.58 : 0.5), w * 0.56),
        x = art.x + art.w * (wide ? 0.4 : 0.5),
        y = art.y + (wide ? 0 : art.h * 0.02),
        from = (wide ? [0.14, 0.4, 0.66] : [0.16, 0.44, 0.7]).map(
          (f) => art.x + art.w * f,
        ),
        me = min(art.w * 0.22, art.h * (wide ? 0.7 : 0.38), 340),
        px = art.x + art.w - me * 0.56,
        rows: [string, string][] = [
          ["Server", "Write the code"],
          ["Mac", "Build the app"],
          ["Cloud", "Test it"],
        ],
        when = [1, 1.9, 2.8],
        row = h / 3.3,
        come = comes(t, 0.1, 0.7),
        top = y - (1 - come) * (art.y + h + 90);
      from.forEach((fx, i) => {
        const v = goes(t, when[i], 0.6);
        if (v <= 0) return;
        const sy = foot - s * 0.8,
          ty = top + h;
        p.strokeStyle = [GREEN, "#9a67c1", "#6fb6d8"][i];
        p.lineWidth = 7;
        p.lineCap = "round";
        p.beginPath();
        p.moveTo(fx, sy);
        const tx = x + (i - 1) * w * 0.3;
        for (let k = 1; k <= 20; k++) {
          const q = k / 20;
          if (q > v) break;
          const e = both(q);
          p.lineTo(mix(fx, tx, e), mix(sy, ty, q));
        }
        p.stroke();
      });
      box(p, x - w / 2, top, w, h, 14, INK, 7);
      box(p, x - w / 2 + 6, top + 6, w - 12, h - 12, 10, "#f4ecdc", 0);
      rows.forEach(([name, job], i) => {
        const v = comes(t, when[i] + 0.5, 0.4);
        if (v <= 0) return;
        p.save();
        p.globalAlpha = v;
        p.translate(x - w / 2 + 14 + (1 - v) * -40, top + h * 0.055 + i * row);
        box(p, 0, 0, w - 28, row * 0.86, 8, PAPER, 2);
        const q = row * 0.86;
        staff(p, [TERM, KETTLE, WINGS][i], q * 0.62, q * 0.96, q * 0.86, {
          shadow: false,
        });
        const size = min(q * 0.4, w * 0.07);
        words(p, job, q * 1.25, q * 0.64, size, INK, "left");
        const tw = w * 0.17;
        box(
          p,
          w - 28 - tw - 10,
          q * 0.25,
          tw,
          q * 0.5,
          q * 0.25,
          [GREEN, "#7a3ba0", "#2b7ba0"][i],
          0,
        );
        fitted(
          p,
          name,
          w - 28 - tw / 2 - 10,
          q * 0.5,
          tw * 0.8,
          q * 0.32,
          PAPER,
        );
        p.restore();
      });
      above(p, foot, () => {
        tower(p, from[0], foot, s, life);
        laptop(p, from[1], foot, s * 1.1, 1, code(p, t - 1), "#17324f");
      });
      cloud(p, from[2], foot - s * 0.5 + sin(stirs(life) * 1.3) * 4, s * 1.15);
      void look;
      person(p, px, foot + (1 - comes(t, 0.3, 0.6)) * me, me, {
        gx: -0.7 * (1 - comes(t, 5, 0.4)),
        gy: -0.6 * (1 - comes(t, 5, 0.4)),
        blink: blinks(life, 3),
      });
    },
  },
  /** The laptop shuts, and the rest goes on. Its own work waits for it. */
  lid: {
    ends: 7,
    band: true,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const s = min(art.w * 0.4, art.h * 0.68, 420),
        a = art.x + art.w * (wide ? 0.25 : 0.24),
        b = art.x + art.w * (wide ? 0.7 : 0.7),
        shut = goes(t, 1.5, 0.5) * (1 - goes(t, 4.9, 0.5)),
        open = 1 - shut * 0.97,
        asleep = shut > 0.6,
        work = t < 1.6 ? t : t < 5.2 ? 1.6 : t - 3.6;
      above(p, foot, () => {
        const make = (who: Who, x: number, clock: number, n: number) => {
          for (let i = 0; i < n; i++) {
            const v = ((stirs(life) * 0 + clock) * 0.55 + i / n) % 1;
            p.save();
            p.globalAlpha = sin(v * PI);
            thing(
              p,
              (["letter", "chart", "web"] as Thing[])[i % 3],
              x + s * (0.34 + 0.16 * sin(i * 2)),
              foot - s * (0.7 + v * 0.7),
              s * 0.2,
              sin(v * 5 + i) * 0.2,
            );
            p.restore();
          }
          void who;
        };
        make(TERM, a, life, 3);
        rises(p, TERM, a, foot - s * 0.5, s * 0.74, t, 0.2, {
          gx: asleep && t < 3 ? 0.8 : 0,
          blink: blinks(life, 3),
          hit: abs(sin(life * 5)) * 0.15,
        });
        tower(p, a, foot + (1 - comes(t, 0.1, 0.6)) * s, s * 0.8, life);
        if (!asleep) make(KETTLE, b, work, 3);
        staff(
          p,
          KETTLE,
          b,
          foot - s * 0.4 + (1 - comes(t, 0.3, 0.6)) * s * 1.3 + shut * s * 0.34,
          s * 0.78,
          {
            blink: asleep ? 1 : blinks(life, 4),
            gy: asleep ? 0 : 0.5,
            hit: sin(part(t, 5.1, 0.4) * PI),
          },
        );
        laptop(
          p,
          b,
          foot + (1 - comes(t, 0.2, 0.6)) * s,
          s * 0.98,
          open,
          code(p, work * 1.2 - 0.6),
          "#17324f",
        );
      });
      if (asleep) zzz(p, b + s * 0.2, foot - s * 0.8, s * 0.8, life, look.fg);
    },
  },
  /** One comes down when there is work, and sleeps when there is none. */
  rent: {
    ends: 6.4,
    class: "right",
    draw(p, { art, foot, wide }, { t, life }, look) {
      const w = min(art.w * 0.8, art.h * 0.72, 560),
        x = art.x + art.w * 0.5,
        down = comes(t, 0.5, 1.1),
        done = goes(t, 4.3, 0.7),
        y =
          mix(-w * 0.6, foot - w * 0.42, down) -
          done * w * 0.1 +
          sin(stirs(life) * 1.3) * 7,
        size = w * 0.6,
        busy = t > 1.5 && t < 4.2,
        asleep = t > 4.9;
      for (let i = 0; i < 4; i++) {
        const v = (chance(i + 2) + (life * (6 + i * 3)) / art.w) % 1;
        p.save();
        p.globalAlpha = min(1, sin(v * PI) * 2.5);
        cloud(
          p,
          art.x + art.w * mix(0.1, 0.86, v),
          art.y + art.h * (0.08 + 0.1 * i),
          art.w * 0.14,
          "#ffffff55",
        );
        p.restore();
      }
      staff(p, WINGS, x, y + w * 0.03, size, {
        blink: asleep ? 1 : blinks(life, 5),
        gx: busy ? sin(t * 5) * 0.5 : 0,
        gy: busy ? 0.7 : 0,
        hit: busy ? abs(sin(t * 8)) * 0.3 : 0,
        shadow: false,
      });
      if (busy || t <= 1.5)
        (p.save(),
          p.translate(x, y + w * 0.08),
          p.scale(down, down),
          laptop(p, 0, 0, w * 0.44, 1, code(p, t - 1.7), "#17324f"),
          p.restore());
      cloud(p, x, y + w * 0.1, w, look.b);
      const meter = comes(t, 1.4, 0.4),
        mw = w * 0.5,
        mh = w * 0.13;
      if (meter) {
        p.save();
        p.translate(x, foot - mh * 0.8);
        p.scale(meter, meter);
        box(
          p,
          -mw / 2,
          -mh / 2,
          mw,
          mh,
          mh * 0.3,
          asleep ? "#3b4658" : GREEN,
          4,
        );
        stitch(p, -mw / 2, -mh / 2, mw, mh, mh * 0.3, "#fff3e2aa", 5, 1.3);
        fitted(
          p,
          asleep ? "Asleep" : "At work",
          0,
          0,
          mw * 0.7,
          mh * 0.66,
          PAPER,
        );
        p.restore();
      }
      if (asleep) zzz(p, x + size * 0.3, y - size * 0.5, size, life, look.fg);
      void wide;
    },
  },
  /** A felt fence around the person's own computers. What comes from outside bounces off it. */
  fence: {
    ends: 5.6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const W = min(art.w * (wide ? 0.58 : 0.8), art.h * 1.7),
        x = art.x + art.w * 0.5,
        H = min(art.h * 0.97, W * 0.62),
        up = comes(t, 0.9, 0.8),
        s = min(W * 0.27, H * 0.62),
        spots = [-0.3, 0.02, 0.32].map((f) => x + W * f),
        ring = (grow: number) => {
          p.beginPath();
          p.moveTo(x - W / 2 - grow, foot + 20);
          p.lineTo(x - W / 2 - grow, foot - H * 0.5);
          p.bezierCurveTo(
            x - W / 2 - grow,
            foot - H - grow,
            x + W / 2 + grow,
            foot - H - grow,
            x + W / 2 + grow,
            foot - H * 0.5,
          );
          p.lineTo(x + W / 2 + grow, foot + 20);
        };
      above(p, foot, () => {
        if (up) {
          p.save();
          p.globalAlpha = up;
          p.fillStyle = cloth(p, look.b);
          ring(0);
          p.fill();
          p.restore();
          p.save();
          p.globalAlpha = up;
          p.strokeStyle = "#b08a4a";
          p.lineWidth = 4;
          p.setLineDash([16, 11]);
          ring(-13);
          p.stroke();
          p.restore();
        }
        const link = comes(t, 1.7, 0.6);
        if (link)
          for (const i of [0, 1])
            for (let k = 0; k < 4; k++) {
              const v = (stirs(life) * 0.5 + k / 4) % 1,
                back = k % 2 ? 1 - v : v;
              p.save();
              p.globalAlpha = sin(v * PI) * link;
              box(
                p,
                mix(spots[i], spots[i + 1], back) - 7,
                foot - s * 0.98 - sin(v * PI) * s * 0.3,
                14,
                14,
                4,
                GOLD,
                2,
              );
              p.restore();
            }
        rises(p, TERM, spots[0], foot - s * 0.6, s * 0.66, t, 0.3, {
          blink: blinks(life, 3),
          gx: 0.5 * sin(life * 0.8),
        });
        tower(p, spots[0], foot + (1 - comes(t, 0.1, 0.6)) * s, s * 0.82, life);
        rises(p, KETTLE, spots[1], foot - s * 0.44, s * 0.7, t, 0.4, {
          blink: blinks(life, 4),
          gx: 0.5 * sin(life * 0.8 + 1),
        });
        laptop(
          p,
          spots[1],
          foot + (1 - comes(t, 0.2, 0.6)) * s,
          s * 0.9,
          1,
          code(p, t - 0.8),
          "#17324f",
        );
        const ph = s * 0.84,
          in_ = comes(t, 0.35, 0.6);
        phone(
          p,
          spots[2] + s * 0.04,
          foot - ph * 0.5 - 6 + (1 - in_) * s * 1.5,
          ph,
          0.05,
          (w) => {
            thing(p, "check", 0, 0, w * 0.6);
          },
        );
      });
      const sign = comes(t, 1.4, 0.45),
        sw = clamp(W * 0.34, 130, 230),
        sh = sw * 0.27;
      if (sign) {
        p.save();
        p.translate(x, foot - H * 0.875 + sh * 0.1);
        p.scale(sign, sign);
        box(p, -sw / 2, -sh / 2, sw, sh, sh * 0.28, GREEN, 4);
        stitch(p, -sw / 2, -sh / 2, sw, sh, sh * 0.28, "#fff3e2aa", 5, 1.4);
        fitted(p, "Tailscale", 0, 0, sw * 0.8, sh * 0.66, PAPER);
        p.restore();
      }
      // Strangers from the open internet.
      [0, 1, 2, 3, 4, 5].forEach((i) => {
        const left = i % 2 === 0,
          cycle = 2.4,
          v = ((stirs(life) + i * 0.41) % cycle) / cycle;
        if (t < 1.9) return;
        const edge = x + (left ? -1 : 1) * W * 0.53,
          far = left ? art.x - 60 : art.x + art.w + 60,
          y = foot - H * (0.16 + 0.15 * (i % 3)),
          hit = v < 0.5 ? v * 2 : 2 - v * 2,
          r = min(s * 0.15, 30),
          X = mix(far, edge + (left ? -r : r), hit);
        p.save();
        p.globalAlpha = min(1, (t - 1.9) * 2);
        p.translate(X, y - abs(sin(v * PI * 2)) * s * 0.22);
        p.rotate((left ? 1 : -1) * v * 7);
        box(p, -r, -r, r * 2, r * 2, r * 0.5, "#c8402f", 4);
        fitted(p, "?", 0, 0, r * 1.3, r * 1.5, PAPER);
        p.restore();
      });
    },
  },
} satisfies Record<string, Scene>;
