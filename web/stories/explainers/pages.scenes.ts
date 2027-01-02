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
  GOLD,
  GREEN,
  INK,
  PAPER,
  RED,
  rises,
  says,
  thing,
  type Scene,
  sheet,
  BLUE,
} from "../felt";
const { sin, min, max, floor, abs, PI } = Math;

export const DAISY: Who = {
  character: "daisy",
  eyes: "round",
  colour: "colour-1",
};
export const TOAD: Who = {
  character: "toadstool",
  eyes: "round",
  colour: "colour-2",
};
export const PAINTER: Who = {
  character: "painter",
  eyes: "deadpan",
  colour: "colour-5",
};
type Block = "numbers" | "list" | "picture" | "staff" | "words";
/** One part of a page, with its top left at 0, 0. */
function block(p: Pen, kind: Block, w: number, h: number) {
  box(
    p,
    0,
    0,
    w,
    h,
    8,
    {
      numbers: "#1f7894",
      list: "#fff6e2",
      picture: "#f2b23a",
      staff: "#f29a8a",
      words: "#e6e0f4",
    }[kind],
    4,
  );
  stitch(
    p,
    0,
    0,
    w,
    h,
    8,
    kind === "numbers" ? "#fff3e2aa" : "#17120d55",
    5,
    1.3,
  );
  p.save();
  p.beginPath();
  p.rect(0, 0, w, h);
  p.clip();
  if (kind === "numbers")
    [0.3, 0.5, 0.42, 0.66, 0.82].forEach((v, i) =>
      box(
        p,
        w * 0.1 + i * w * 0.165,
        h * 0.9 - v * h * 0.78,
        w * 0.11,
        v * h * 0.78,
        3,
        i === 4 ? GOLD : PAPER,
        0,
      ),
    );
  else if (kind === "list")
    for (let i = 0; i < 3; i++) {
      const y = h * (0.24 + i * 0.27),
        r = min(h * 0.09, 12);
      disc(p, w * 0.12, y, r, i < 2 ? GREEN : "#d9cbb0");
      box(
        p,
        w * 0.22,
        y - r * 0.45,
        w * (0.5 + 0.16 * chance(i + 2)),
        r * 0.9,
        3,
        "#cbbb9b",
        0,
      );
    }
  else if (kind === "picture")
    thing(p, "rocket", w / 2, h * 0.5, min(w, h) * 0.8, 0.3);
  else if (kind === "staff")
    [DAISY, TOAD, PAINTER].forEach((who, i) =>
      staff(
        p,
        who,
        w * (0.2 + i * 0.3),
        h + h * 0.08,
        min(h * 0.84, w * 0.34),
        {},
      ),
    );
  else
    for (let i = 0; i < 4; i++)
      box(
        p,
        w * 0.08,
        h * (0.18 + i * 0.18),
        w * (0.58 + 0.25 * chance(i + 6)),
        h * 0.06,
        3,
        "#a99fc4",
        0,
      );
  p.restore();
}
type Pen = Parameters<Scene["draw"]>[0];
type Spot = [number, number, number, number];
/** The places of the five parts, as shares of the page. */
const PLANS: Record<Block, Spot>[] = [
  {
    words: [0, 0, 1, 0.2],
    list: [0, 0.23, 0.48, 0.37],
    picture: [0.52, 0.23, 0.48, 0.37],
    staff: [0, 0.63, 1, 0.15],
    numbers: [0, 0.81, 1, 0.19],
  },
  {
    numbers: [0, 0, 1, 0.34],
    words: [0, 0.37, 0.48, 0.22],
    list: [0.52, 0.37, 0.48, 0.35],
    staff: [0, 0.62, 0.48, 0.38],
    picture: [0.52, 0.75, 0.48, 0.25],
  },
  {
    picture: [0, 0, 0.44, 0.48],
    numbers: [0.48, 0, 0.52, 0.3],
    staff: [0.48, 0.33, 0.52, 0.3],
    list: [0, 0.51, 0.44, 0.49],
    words: [0.48, 0.66, 0.52, 0.34],
  },
];
/** A page whose parts move from one plan to the next. */
function page(
  p: Pen,
  x: number,
  y: number,
  w: number,
  h: number,
  plan: number,
  came: number,
) {
  box(p, x, y, w, h, 14, INK, 8);
  box(p, x + 6, y + 6, w - 12, h - 12, 10, "#f4ecdc", 0);
  const pad = w * 0.05,
    iw = w - pad * 2,
    ih = h - pad * 2,
    a = PLANS[floor(plan) % 3],
    b = PLANS[(floor(plan) + 1) % 3],
    v = plan % 1;
  (Object.keys(a) as Block[]).forEach((kind, i) => {
    const show = out(clamp(came * 5 - i * 0.8));
    if (show <= 0) return;
    const e = both(clamp(v * 1.5 - i * 0.1)),
      [bx, by, bw, bh] = a[kind].map((from, k) => mix(from, b[kind][k], e)),
      lift = sin(e * PI);
    p.save();
    p.translate(
      x + pad + bx * iw,
      y + pad + by * ih - lift * 10 + (1 - show) * -60,
    );
    p.globalAlpha = show;
    p.rotate(lift * (i % 2 ? 0.035 : -0.035));
    block(p, kind, bw * iw, bh * ih);
    p.restore();
  });
}
export const SCENES = {
  /** The parts of a page change places. */
  moving: {
    ends: 7,
    draw(p, { art, foot, wide }, { t, life }) {
      const h = min(art.h * (wide ? 0.74 : 0.8), art.w * (wide ? 1.1 : 0.96)),
        w = h * (wide ? 0.84 : 0.8),
        x = art.x + art.w * (wide ? 0.42 : 0.38) - w / 2,
        size = min(art.w * 0.42, art.h * 0.44, 330),
        move = goes(t, 2.2, 1.3) + goes(t, 4.6, 1.3),
        y = foot - h + (1 - comes(t, 0.05, 0.6)) * h * 1.2;
      above(p, foot, () =>
        page(p, x, y, w, h + 20, min(move, 1.9999), part(t, 0.5, 1.3)),
      );
      rises(p, DAISY, art.x + art.w - size * 0.47, foot, size, t, 0.2, {
        gx: -0.7 * (1 - comes(t, 6.4, 0.4)),
        gy: t < 6 ? sin(t * 2.2) * 0.5 : 0,
        hit:
          max(sin(part(t, 2.1, 0.4) * PI), sin(part(t, 4.5, 0.4) * PI)) * 0.8,
        blink: blinks(life, 4),
      });
    },
  },
  /** One sentence, and the numbers go to the top. */
  asking: {
    ends: 4.6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.28, art.h * 0.54, 330),
        h = min(art.h * 0.97, art.w * 0.5),
        w = min(h * (wide ? 1.1 : 0.8), art.w * 0.42),
        x = art.x + art.w * (wide ? 0.43 : 0.44),
        px = art.x + art.w * (wide ? 0.82 : 0.83),
        ox = art.x + art.w * (wide ? 0.11 : 0.12),
        bw = min(art.x + art.w - 8 - (x + w / 2 + 8), 380),
        bh = clamp(size * 0.3, 42, 84);
      above(p, foot, () =>
        page(
          p,
          x - w / 2,
          foot - h * comes(t, 0.05, 0.7),
          w,
          h + 16,
          min(goes(t, 2.3, 1.2), 0.9999),
          1,
        ),
      );
      rises(p, TOAD, ox, foot, size * 0.92, t, 0.2, {
        gx: t < 2.1 ? 0.8 : 0.6 * (1 - comes(t, 4.2, 0.4)),
        hit: sin(part(t, 2, 0.4) * PI),
        blink: blinks(life, 4),
      });
      person(p, px, foot + (1 - comes(t, 0.25, 0.6)) * size, size, {
        gx: -0.8 * (1 - comes(t, 4.2, 0.4)),
        blink: max(blinks(life, 3), sin(part(t, 3.7, 0.3) * PI)),
      });
      says(
        p,
        "Numbers on top, please",
        clamp(px, art.x, art.x + art.w - bw / 2 - 8),
        foot - size - 18,
        bw,
        bh,
        comes(t, 0.9, 0.35),
        px,
      );
    },
  },
  /** One press, and the work starts. */
  button: {
    ends: 5.2,
    class: "right",
    draw(p, { art, foot, wide }, { t, life }) {
      const w = min(art.w * 0.86, art.h * 1.05, 560),
        x = art.x + art.w * 0.5,
        r = w * 0.36,
        ry = r * 0.42,
        press = sin(part(t, 1.5, 0.32) * PI) + sin(part(t, 3.1, 0.32) * PI),
        base = foot - ry * 0.7,
        high = r * 0.44 * (1 - press * 0.75),
        top = base - high,
        come = comes(t, 0.1, 0.6),
        tiny = min(w * 0.28, art.h * 0.3),
        down = (1 - come) * art.h;
      p.save();
      p.translate(0, down);
      // The Workers jump out from behind it.
      [0, 1, 2, 3].forEach((i) => {
        const v = part(t, (i < 2 ? 1.75 : 3.35) + (i % 2) * 0.14, 0.7);
        if (v <= 0) return;
        const side = [-1, 1, -0.52, 0.52][i],
          far = i < 2 ? 0.41 : 0.3,
          back = i > 1;
        if (back)
          staff(
            p,
            DAISY,
            x + side * w * far * out(v),
            base -
              ry * 0.7 -
              high -
              sin(v * PI) * art.h * 0.22 +
              tiny * (1 - out(v)) * 1.1 +
              tiny * 0.1,
            tiny,
            {
              blink: blinks(life, i + 5),
              hit: sin(part(t, 4.05, 0.3) * PI) * 0.6,
              gx: -side * 0.5 * (1 - comes(t, 4.7, 0.4)),
            },
          );
      });
      const oval = (cy: number, rx: number, y_: number, colour: string) => {
        p.save();
        p.translate(x, cy);
        p.fillStyle = cloth(p, colour);
        p.beginPath();
        p.ellipse(0, 0, rx, y_, 0, 0, TAU);
        p.fill();
        p.restore();
      };
      p.fillStyle = "rgba(8,4,12,.25)";
      p.beginPath();
      p.ellipse(x + 4, base + ry * 0.22, r * 1.28, ry * 1.2, 0, 0, TAU);
      p.fill();
      oval(base + ry * 0.1, r * 1.26, ry * 1.18, INK);
      oval(base, r, ry, "#8f2a1c");
      p.fillStyle = cloth(p, "#8f2a1c");
      p.fillRect(x - r, top, r * 2, high);
      oval(top, r, ry, RED);
      p.save();
      p.strokeStyle = "#ffd9c9";
      p.lineWidth = 2;
      p.setLineDash([7, 6]);
      p.beginPath();
      p.ellipse(x, top, r * 0.88, ry * 0.84, 0, 0, TAU);
      p.stroke();
      p.restore();
      fitted(p, "This week’s post", x, top, r * 1.45, ry * 1.1, PAPER);
      [0, 1].forEach((i) => {
        const v = part(t, 1.75 + i * 0.14, 0.7);
        if (v <= 0) return;
        const side = i ? 1 : -1,
          X = x + side * w * 0.41 * out(v),
          Y = foot + tiny * 0.02 - sin(v * PI) * art.h * 0.34;
        staff(p, DAISY, X, Y, tiny, {
          blink: blinks(life, i + 5),
          gx: -side * 0.4 * (1 - comes(t, 4.7, 0.4)),
        });
        thing(
          p,
          i ? "chart" : "cup",
          X,
          Y - tiny * 1.22 + sin(stirs(life) * 2 + i) * 3,
          tiny * 0.5 * out(v),
          side * 0.1,
        );
      });
      p.restore();
      void wide;
    },
  },
  /** The last page of Review, in three looks. */
  last: {
    ends: 7,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const h = min(art.h * 0.84, art.w * 0.5),
        w = min(h * 1.62, art.w * (wide ? 0.62 : 0.94)),
        H = min(h, w / 1.5),
        x = art.x + art.w * (wide ? 0.36 : 0.5),
        y = foot - H - (wide ? H * 0.1 : art.h * 0.3),
        come = comes(t, 0.05, 0.7),
        a = goes(t, 2.2, 0.8),
        b = goes(t, 4.5, 0.8),
        size = min(
          art.w * (wide ? 0.24 : 0.3),
          art.h * (wide ? 0.64 : 0.36),
          340,
        );
      p.save();
      p.translate(x, y - (1 - come) * (art.h + H));
      if (wide) {
        box(p, -w * 0.05, H * 0.9, w * 0.1, H * 0.25, 4, INK, 0);
      }
      box(p, -w / 2 - 8, -8, w + 16, H + 16, 14, INK, 7);
      p.beginPath();
      p.rect(-w / 2, 0, w, H);
      p.clip();
      const calm = () => {
        p.fillStyle = cloth(p, "#8fd0ee");
        p.fillRect(-w / 2, 0, w, H);
        disc(p, w * 0.26, H * 0.28, H * 0.12, GOLD);
        for (let k = 0; k < 3; k++) {
          p.fillStyle = cloth(p, ["#5aa7c8", "#33789c", "#1d5a7c"][k]);
          p.beginPath();
          p.moveTo(-w / 2, H);
          for (let i = 0; i <= 24; i++)
            p.lineTo(
              -w / 2 + (i * w) / 24,
              H * (0.58 + k * 0.13) +
                sin(i * 0.8 + stirs(life) * (0.9 + k * 0.3) + k * 2) *
                  H *
                  0.025,
            );
          p.lineTo(w / 2, H);
          p.fill();
        }
        words(p, "All done", -w * 0.2, H * 0.36, H * 0.15, INK);
      };
      const numbers = () => {
        p.fillStyle = cloth(p, "#133a4a");
        p.fillRect(-w / 2, 0, w, H);
        words(p, "Your week", -w * 0.42, H * 0.24, H * 0.14, PAPER, "left");
        const grow = comes(t, 2.9, 0.8);
        [0.3, 0.42, 0.36, 0.55, 0.5, 0.7, 0.86].forEach((v, i) =>
          box(
            p,
            -w * 0.42 + i * w * 0.122,
            H * 0.9 - v * H * 0.56 * grow,
            w * 0.085,
            v * H * 0.56 * grow,
            4,
            i === 6 ? GOLD : "#9ed3dc",
            0,
          ),
        );
      };
      const party = () => {
        p.fillStyle = cloth(p, "#f29a8a");
        p.fillRect(-w / 2, 0, w, H);
        words(p, "Go outside", 0, H * 0.26, H * 0.17, INK);
        [TOAD, DAISY, TOAD, DAISY, TOAD].forEach((who, i) =>
          staff(
            p,
            who,
            -w * 0.4 + i * w * 0.2,
            H + H * 0.03 - abs(sin(stirs(life) * 4 + i)) * H * 0.07,
            H * 0.5,
            { tilt: sin(life * 4 + i) * 0.07, shadow: false },
          ),
        );
      };
      calm();
      if (a > 0) {
        p.save();
        p.beginPath();
        p.rect(-w / 2, 0, w * a, H);
        p.clip();
        numbers();
        p.restore();
      }
      if (b > 0) {
        p.save();
        p.beginPath();
        p.rect(-w / 2, 0, w * b, H);
        p.clip();
        party();
        p.restore();
      }
      for (const v of [a, b])
        if (v > 0 && v < 1)
          box(p, -w / 2 + w * v - 7, -6, 14, H + 12, 4, PAPER, 3);
      p.restore();
      const px = wide ? art.x + art.w * 0.85 : art.x + art.w * 0.5;
      rises(p, PAINTER, px, foot, size, t, 0.2, {
        gx: (wide ? -0.7 : 0) * (1 - comes(t, 6.2, 0.4)),
        gy: wide ? 0 : -0.8 * (1 - comes(t, 6.2, 0.4)),
        hit: max(sin(part(t, 2.1, 0.5) * PI), sin(part(t, 4.4, 0.5) * PI)),
        blink: blinks(life, 4),
      });
    },
  },
  /** Three buttons, and what comes out of each. */
  does: {
    ends: 6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const spots = (wide ? [0.18, 0.5, 0.82] : [0.27, 0.27, 0.27]).map(
          (f) => art.x + art.w * f,
        ),
        row = min(art.h / 3, 150),
        bw = wide ? min(art.w * 0.28, 330) : min(art.w * 0.46, 260),
        bh = wide ? clamp(bw * 0.3, 40, 92) : min(row * 0.44, 62),
        top = wide ? min(art.h * 0.9, bw * 1.5 + bh) : row,
        labels = ["Write a post", "Report a bug", "Order beans"],
        colours = [RED, BLUE, "#9a6620"],
        cast = [DAISY, TOAD, PAINTER],
        when = [1, 2.5, 4],
        s = wide ? bw * 0.5 : row * 0.62;
      labels.forEach((label, i) => {
        const x = spots[i],
          by = wide ? foot - bh * 0.75 : foot - row * (2 - i) - bh * 0.75,
          up = comes(t, 0.1 + i * 0.12, 0.5),
          press = sin(part(t, when[i], 0.3) * PI),
          out_ = comes(t, when[i] + 0.3, 0.6);
        if (!up) return;
        if (out_ > 0)
          above(p, by, () => {
            rises(p, cast[i], x - bw * 0.18, by, s, t, when[i] + 0.25, {
              gx: 0.6 * (1 - comes(t, 5.5, 0.4)),
              blink: blinks(life, i + 3),
              hit: sin(part(t, when[i] + 0.7, 0.35) * PI) * 0.6,
            });
            const X = x + bw * 0.24,
              rise = (1 - out_) * top;
            if (i === 0) {
              p.save();
              p.translate(0, rise);
              sheet(p, X, by - s * 1.02, bw * 0.44, s * 0.84, "Post");
              p.restore();
            } else if (i === 2) {
              p.save();
              p.translate(X, by - s * 0.62 + rise);
              thing(p, "calendar", 0, 0, s * 0.66, 0.05);
              p.restore();
            }
          });
        const note = comes(t, when[i] + 0.75, 0.35),
          nh = clamp(bh * 0.74, 34, 62),
          told = ["A Worker starts", "What is broken?", "Tomorrow at 9:00"][i];
        if (wide)
          says(p, told, x, by - s * 1.16, bw * 0.98, nh, note, x - bw * 0.18);
        else if (note) {
          const X = art.x + art.w * 0.76,
            nw = art.w * 0.42;
          p.save();
          p.translate(X, by);
          p.scale(note, note);
          box(p, -nw / 2, -bh * 0.42, nw, bh * 0.84, bh * 0.2, PAPER, 4);
          fitted(p, told, 0, 0, nw * 0.86, bh * 0.56, INK);
          p.restore();
        }
        p.save();
        p.translate(x, by + bh * 0.1);
        p.scale(up, up);
        box(p, -bw / 2, -bh / 2 + 9, bw, bh, bh * 0.3, "#1c0d08", 0);
        p.translate(0, press * 8);
        box(p, -bw / 2, -bh / 2, bw, bh, bh * 0.3, colours[i], 2);
        stitch(p, -bw / 2, -bh / 2, bw, bh, bh * 0.3, "#fff3e2aa", 6, 1.5);
        fitted(p, label, 0, 0, bw * 0.82, bh * 0.56, PAPER);
        p.restore();
      });
    },
  },
} satisfies Record<string, Scene>;
