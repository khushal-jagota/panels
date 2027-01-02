import {
  blinks,
  box,
  chance,
  cloth,
  comes,
  disc,
  fitted,
  inkOn,
  staff,
  stitch,
  stirs,
  TAU,
  words,
  type Pen,
  type Pose,
  type Who,
} from "@wrapped/draw";
import type { Look } from "@wrapped/looks";
import type { Moment, Room } from "@wrapped/scenes";

export type Scene = {
  ends: number;
  class?: "whole" | "right" | "over";
  /** On a wide screen, the scene takes the whole width under the words. */ band?: boolean;
  draw: (p: Pen, room: Room, now: Moment, look: Look) => void;
};
const { sin, min, max, PI } = Math;
export const PAPER = "#fff6e2",
  INK = "#17120d",
  RED = "#c8402a",
  GREEN = "#2f7a4a",
  BLUE = "#2a5ba0",
  GOLD = "#f2b23a",
  PINK = "#f29aa8";

export type Thing =
  | "cup"
  | "calendar"
  | "web"
  | "letter"
  | "case"
  | "chart"
  | "coin"
  | "rocket"
  | "house"
  | "film"
  | "bell"
  | "button"
  | "moon"
  | "phone"
  | "laptop"
  | "tower"
  | "cloud"
  | "chat"
  | "check"
  | "tag";
/** One thing to look after, cut from felt. `x`, `y` is its middle. */
export function thing(
  p: Pen,
  kind: Thing,
  x: number,
  y: number,
  s: number,
  turn = 0,
) {
  p.save();
  p.translate(x, y);
  p.rotate(turn);
  const u = s / 100;
  p.scale(u, u);
  if (kind === "cup") {
    p.strokeStyle = cloth(p, RED);
    p.lineWidth = 11;
    p.beginPath();
    p.arc(33, 2, 17, -PI / 2, PI / 2);
    p.stroke();
    box(p, -38, -26, 70, 62, 20, RED, 5);
    stitch(p, -38, -26, 70, 62, 20, "#ffd9c9", 7, 2);
    box(p, -34, -32, 62, 15, 8, "#4a2413", 0);
    box(p, -46, 36, 88, 11, 6, PAPER, 4);
  } else if (kind === "calendar") {
    box(p, -42, -36, 84, 82, 10, PAPER, 5);
    box(p, -42, -36, 84, 27, 10, BLUE, 0);
    for (const at of [-20, 20]) box(p, at - 4, -46, 8, 20, 4, INK, 0);
    for (let i = 0; i < 8; i++)
      box(
        p,
        -32 + (i % 4) * 17,
        i < 4 ? 2 : 21,
        12,
        12,
        3,
        i === 0 ? RED : "#d9cbb0",
        0,
      );
  } else if (kind === "web") {
    box(p, -48, -36, 96, 74, 10, PAPER, 5);
    box(p, -48, -36, 96, 19, 9, GREEN, 0);
    for (let i = 0; i < 3; i++) disc(p, -38 + i * 11, -26.5, 3.4, PAPER);
    box(p, -39, -9, 40, 38, 5, GOLD, 0);
    for (const at of [-7, 5, 17])
      box(p, 9, at, at === 17 ? 18 : 30, 7, 3, "#cbbb9b", 0);
  } else if (kind === "letter") {
    box(p, -46, -30, 92, 62, 7, PAPER, 5);
    p.strokeStyle = "#cdb98f";
    p.lineWidth = 4;
    p.lineJoin = "round";
    p.beginPath();
    p.moveTo(-43, -27);
    p.lineTo(0, 8);
    p.lineTo(43, -27);
    p.stroke();
    disc(p, 0, 8, 9, RED);
  } else if (kind === "case") {
    p.strokeStyle = cloth(p, INK);
    p.lineWidth = 8;
    p.beginPath();
    p.roundRect(-17, -45, 34, 30, 8);
    p.stroke();
    box(p, -46, -28, 92, 68, 12, "#9a6620", 5);
    stitch(p, -46, -28, 92, 68, 12, "#f0cf96", 6, 2);
    for (const at of [-28, 18]) box(p, at, -28, 10, 68, 2, "#5d3a12", 0);
  } else if (kind === "chart") {
    box(p, -45, -38, 90, 78, 9, PAPER, 5);
    [
      [24, BLUE],
      [40, GOLD],
      [56, RED],
    ].forEach(([h, c], i) =>
      box(
        p,
        -32 + i * 23,
        31 - (h as number),
        17,
        h as number,
        4,
        c as string,
        0,
      ),
    );
  } else if (kind === "coin") {
    disc(p, 0, 0, 42, GOLD, 5);
    p.strokeStyle = "#8a5b10";
    p.lineWidth = 2.4;
    p.setLineDash([7, 6]);
    p.beginPath();
    p.arc(0, 0, 33, 0, TAU);
    p.stroke();
    p.setLineDash([]);
    box(p, -5, -19, 10, 38, 4, "#8a5b10", 0);
  } else if (kind === "house") {
    p.fillStyle = cloth(p, RED);
    p.beginPath();
    p.moveTo(-50, -6);
    p.lineTo(0, -48);
    p.lineTo(50, -6);
    p.fill();
    box(p, -37, -8, 74, 50, 4, PAPER, 5);
    box(p, -9, 12, 20, 30, 4, BLUE, 0);
    box(p, -29, 2, 14, 14, 2, GOLD, 0);
    box(p, 17, 2, 14, 14, 2, GOLD, 0);
  } else if (kind === "film") {
    box(p, -48, -34, 96, 70, 9, INK, 5);
    for (let i = 0; i < 5; i++)
      for (const y of [-29, 24]) box(p, -41 + i * 18, y, 9, 7, 2, PAPER, 0);
    p.fillStyle = cloth(p, GOLD);
    p.beginPath();
    p.moveTo(-10, -15);
    p.lineTo(17, 1);
    p.lineTo(-10, 17);
    p.fill();
  } else if (kind === "bell") {
    disc(p, 0, 33, 10, RED, 2);
    p.fillStyle = cloth(p, GOLD);
    p.beginPath();
    p.moveTo(-38, 28);
    p.bezierCurveTo(-26, 14, -32, -38, 0, -40);
    p.bezierCurveTo(32, -38, 26, 14, 38, 28);
    p.closePath();
    p.fill();
    disc(p, 0, -42, 6, GOLD);
  } else if (kind === "button") {
    p.fillStyle = cloth(p, INK);
    p.beginPath();
    p.ellipse(0, 20, 46, 20, 0, 0, TAU);
    p.fill();
    p.fillStyle = cloth(p, "#8f2a1c");
    p.beginPath();
    p.ellipse(0, 10, 35, 16, 0, 0, TAU);
    p.fill();
    p.fillRect(-35, -10, 70, 20);
    p.fillStyle = cloth(p, RED);
    p.beginPath();
    p.ellipse(0, -10, 35, 16, 0, 0, TAU);
    p.fill();
  } else if (kind === "moon") {
    disc(p, 0, 0, 38, PAPER, 4);
    for (const [x, y, r] of [
      [-12, -10, 8],
      [13, 6, 11],
      [-8, 18, 5],
    ])
      disc(p, x, y, r, "#dfcfa8");
  } else if (kind === "phone") {
    box(p, -25, -47, 50, 94, 11, INK, 5);
    box(p, -20, -39, 40, 74, 5, PAPER, 0);
    box(p, -15, -32, 30, 22, 4, BLUE, 0);
    box(p, -15, 16, 30, 11, 5, GREEN, 0);
    for (const y of [-4, 4]) box(p, -15, y, 24, 4, 2, "#cbbb9b", 0);
  } else if (kind === "laptop") {
    laptop(p, 0, 34, 84);
  } else if (kind === "tower") {
    tower(p, 0, 42, 86, 0);
  } else if (kind === "cloud") {
    cloud(p, 0, 6, 96);
  } else if (kind === "chat") {
    p.fillStyle = cloth(p, BLUE);
    p.beginPath();
    p.moveTo(-22, 14);
    p.lineTo(-24, 42);
    p.lineTo(6, 16);
    p.fill();
    box(p, -46, -36, 92, 58, 22, BLUE, 4);
    for (const x of [-20, 0, 20]) disc(p, x, -7, 6, PAPER);
  } else if (kind === "check") {
    disc(p, 0, 0, 41, GREEN, 5);
    p.strokeStyle = PAPER;
    p.lineWidth = 11;
    p.lineCap = p.lineJoin = "round";
    p.beginPath();
    p.moveTo(-18, 1);
    p.lineTo(-5, 15);
    p.lineTo(19, -14);
    p.stroke();
  } else if (kind === "tag") {
    p.fillStyle = cloth(p, GREEN);
    p.beginPath();
    p.moveTo(-46, 0);
    p.lineTo(-22, -30);
    p.lineTo(46, -30);
    p.lineTo(46, 30);
    p.lineTo(-22, 30);
    p.closePath();
    p.fill();
    disc(p, -24, 0, 6, PAPER);
    words(p, "%", 14, 15, 42, PAPER);
  } else {
    p.fillStyle = cloth(p, GOLD);
    p.beginPath();
    p.moveTo(-10, 34);
    p.lineTo(0, 54 + 4 * sin(stirs(performance.now() / 1000) * 18));
    p.lineTo(10, 34);
    p.fill();
    for (const side of [-1, 1]) {
      p.fillStyle = cloth(p, BLUE);
      p.beginPath();
      p.moveTo(side * 17, 6);
      p.lineTo(side * 34, 36);
      p.lineTo(side * 13, 31);
      p.fill();
    }
    p.fillStyle = cloth(p, PAPER);
    p.beginPath();
    p.moveTo(0, -50);
    p.bezierCurveTo(26, -26, 23, 14, 14, 35);
    p.lineTo(-14, 35);
    p.bezierCurveTo(-23, 14, -26, -26, 0, -50);
    p.fill();
    disc(p, 0, -9, 9, BLUE);
  }
  p.restore();
}
export const ALL: Thing[] = [
  "cup",
  "calendar",
  "web",
  "letter",
  "case",
  "chart",
  "rocket",
];
export const says = (
  p: Pen,
  text: string,
  x: number,
  low: number,
  w: number,
  h: number,
  show: number,
  tail: number,
) => {
  if (show <= 0) return;
  p.save();
  p.translate(tail, low + 14);
  p.scale(show, show);
  p.translate(-tail, -low - 14);
  p.fillStyle = "#fff8ea";
  p.beginPath();
  p.moveTo(tail - 11, low - 4);
  p.lineTo(tail + 11, low - 4);
  p.lineTo(tail, low + 14);
  p.fill();
  box(p, x - w / 2, low - h, w, h, 14, "#fff8ea", 5);
  fitted(p, text, x, low - h / 2, w * 0.84, h * 0.62, INK);
  p.restore();
};
/** A sheet with a title and lines, as long as `h`. */
export function sheet(
  p: Pen,
  x: number,
  top: number,
  w: number,
  h: number,
  title: string,
  colour = PAPER,
) {
  box(p, x - w / 2, top, w, h, 5, colour, 4);
  p.save();
  p.beginPath();
  p.rect(x - w / 2, top, w, h - 6);
  p.clip();
  words(p, title, x - w * 0.38, top + w * 0.24, w * 0.17, INK, "left");
  p.fillStyle = INK;
  p.globalAlpha = 0.26;
  for (let i = 0, y = top + w * 0.38; y < top + h - 10; i++, y += w * 0.125) {
    p.beginPath();
    p.roundRect(
      x - w * 0.38,
      y,
      w * (0.5 + 0.26 * chance(i + 3)),
      w * 0.045,
      2,
    );
    p.fill();
  }
  p.restore();
}

/** A member of the staff who comes up from behind the edge at `when`. */
export const rises = (
  p: Pen,
  who: Who,
  x: number,
  foot: number,
  size: number,
  t: number,
  when: number,
  pose: Pose = {},
) =>
  staff(p, who, x, foot + (1 - comes(t, when, 0.6)) * size * 1.15, size, pose);
/** Nothing shows below the edge. */
export function above(p: Pen, foot: number, draw: () => void) {
  p.save();
  p.beginPath();
  p.rect(-50, -50, 9999, foot + 50);
  p.clip();
  draw();
  p.restore();
}
export function zzz(
  p: Pen,
  x: number,
  y: number,
  size: number,
  life: number,
  colour: string,
) {
  for (let i = 0; i < 3; i++) {
    const v = (stirs(life) * 0.6 + i / 3) % 1;
    p.save();
    p.globalAlpha = sin(v * PI);
    words(
      p,
      "z",
      x + size * (0.1 + 0.16 * i) * (0.5 + v),
      y - size * v * 0.5,
      size * (0.13 + 0.08 * v),
      colour,
    );
    p.restore();
  }
}
export function laptop(
  p: Pen,
  x: number,
  foot: number,
  w: number,
  open = 1,
  screen?: (w: number, h: number) => void,
  back = BLUE,
) {
  const h = w * 0.64,
    base = w * 0.075,
    up = max(0.05, open);
  p.save();
  p.translate(x, foot - base);
  p.save();
  p.scale(1, up);
  box(p, -w / 2, -h, w, h, w * 0.05, INK, 4);
  box(p, -w * 0.46, -h * 0.94, w * 0.92, h * 0.86, w * 0.025, back, 0);
  if (screen && open > 0.35) {
    p.beginPath();
    p.rect(-w * 0.46, -h * 0.94, w * 0.92, h * 0.86);
    p.clip();
    p.translate(0, -h * 0.51);
    screen(w * 0.92, h * 0.86);
  }
  p.restore();
  box(p, -w * 0.57, 0, w * 1.14, base, base / 2, "#cfc6b6", 4);
  box(p, -w * 0.09, 0, w * 0.18, base * 0.4, 2, "#9d9482", 0);
  p.restore();
}
export function tower(
  p: Pen,
  x: number,
  foot: number,
  h: number,
  life: number,
  colour = "#3b4658",
) {
  const w = h * 0.62,
    n = 4,
    one = h * 0.2;
  box(p, x - w / 2, foot - h, w, h, h * 0.05, colour, 5);
  stitch(
    p,
    x - w / 2,
    foot - h,
    w,
    h,
    h * 0.05,
    "#9fb0c8",
    h * 0.03,
    max(1, h * 0.008),
  );
  for (let i = 0; i < n; i++) {
    const y = foot - h * 0.93 + i * one * 1.12;
    box(p, x - w * 0.4, y, w * 0.8, one * 0.82, 4, "#1c222d", 0);
    for (let k = 0; k < 3; k++)
      disc(
        p,
        x - w * 0.28 + k * w * 0.13,
        y + one * 0.41,
        one * 0.11,
        sin(
          (life ? stirs(life) : 0) * (4 + chance(i * 3 + k) * 5) + k * 2 + i,
        ) > -0.2
          ? ["#7fe08a", GOLD, "#7fe08a"][k]
          : "#3a4a3c",
      );
    box(p, x + w * 0.1, y + one * 0.3, w * 0.22, one * 0.2, 2, "#4a5870", 0);
  }
}
export function cloud(
  p: Pen,
  x: number,
  y: number,
  w: number,
  colour = "#fdf7ea",
) {
  p.save();
  p.shadowColor = "rgba(8,4,12,.28)";
  p.shadowBlur = w * 0.05;
  p.shadowOffsetY = w * 0.04;
  p.fillStyle = cloth(p, colour);
  p.beginPath();
  for (const [dx, dy, r] of [
    [-0.3, 0.06, 0.17],
    [-0.1, -0.09, 0.22],
    [0.15, -0.05, 0.2],
    [0.33, 0.07, 0.15],
  ]) {
    p.moveTo(x + dx * w + r * w, y + dy * w);
    p.arc(x + dx * w, y + dy * w, r * w, 0, TAU);
  }
  p.roundRect(x - w * 0.46, y, w * 0.93, w * 0.22, w * 0.11);
  p.fill();
  p.restore();
}
export function phone(
  p: Pen,
  x: number,
  y: number,
  h: number,
  turn: number,
  screen: (w: number, h: number) => void,
) {
  const w = h * 0.5;
  p.save();
  p.translate(x, y);
  p.rotate(turn);
  box(p, -w / 2, -h / 2, w, h, h * 0.075, INK, 7);
  const iw = w * 0.88,
    ih = h * 0.94;
  p.beginPath();
  p.roundRect(-iw / 2, -ih / 2, iw, ih, h * 0.05);
  p.clip();
  p.fillStyle = cloth(p, PAPER);
  p.fillRect(-iw / 2, -ih / 2, iw, ih);
  screen(iw, ih);
  box(
    p,
    -w * 0.14,
    -ih / 2 + h * 0.018,
    w * 0.28,
    h * 0.026,
    h * 0.013,
    INK,
    0,
  );
  p.restore();
}
/** A felt card with something on it. Its middle is 0, 0. */
export type Face = "text" | "flat" | "film" | "chart" | "choice" | "post";
export function face(
  p: Pen,
  kind: Face,
  w: number,
  h: number,
  name = "",
  seed = 0,
) {
  box(p, -w / 2, -h / 2, w, h, w * 0.05, PAPER, 6);
  stitch(
    p,
    -w / 2,
    -h / 2,
    w,
    h,
    w * 0.05,
    "#cdb98f",
    w * 0.025,
    max(1, w * 0.006),
  );
  const line = (y: number, wide: number, tall = 0.035) => {
    p.save();
    p.globalAlpha = 0.24;
    p.fillStyle = INK;
    p.beginPath();
    p.roundRect(-w * 0.4, y * h, w * wide, h * tall, 3);
    p.fill();
    p.restore();
  };
  if (kind === "text")
    for (let i = 0; i < 9; i++)
      line(-0.4 + i * 0.092, 0.55 + 0.25 * chance(i + seed));
  else if (kind === "flat") {
    box(
      p,
      -w * 0.42,
      -h * 0.43,
      w * 0.84,
      h * 0.48,
      w * 0.03,
      ["#8fd0ee", "#f2b23a", "#b9cfa0"][seed % 3],
      0,
    );
    thing(p, "house", 0, -h * 0.19, min(w * 0.5, h * 0.4));
    fitted(p, name, 0, h * 0.18, w * 0.76, h * 0.16, INK);
    line(0.3, 0.56);
    line(0.37, 0.4);
  } else if (kind === "film") {
    box(p, -w * 0.42, -h * 0.42, w * 0.84, h * 0.68, w * 0.03, "#17324f", 0);
    disc(p, 0, -h * 0.08, min(w, h) * 0.15, GOLD, 3);
    const r = min(w, h) * 0.07;
    p.fillStyle = INK;
    p.beginPath();
    p.moveTo(-r * 0.7, -h * 0.08 - r);
    p.lineTo(r, -h * 0.08);
    p.lineTo(-r * 0.7, -h * 0.08 + r);
    p.fill();
    box(p, -w * 0.42, h * 0.34, w * 0.84, h * 0.03, 3, "#d9cbb0", 0);
    box(p, -w * 0.42, h * 0.34, w * 0.36, h * 0.03, 3, RED, 0);
  } else if (kind === "chart") {
    [0.3, 0.45, 0.38, 0.62, 0.7].forEach((v, i) =>
      box(
        p,
        -w * 0.38 + i * w * 0.16,
        h * 0.32 - v * h * 0.9,
        w * 0.11,
        v * h * 0.9,
        4,
        [BLUE, BLUE, BLUE, GOLD, RED][i],
        0,
      ),
    );
    box(p, -w * 0.42, h * 0.34, w * 0.84, h * 0.02, 2, INK, 0);
  } else if (kind === "choice") {
    line(-0.38, 0.6, 0.05);
    line(-0.29, 0.45, 0.05);
    [
      ["Blue door", BLUE],
      ["Red door", RED],
    ].forEach(([label, c], i) => {
      box(
        p,
        -w * 0.4,
        -h * 0.14 + i * h * 0.25,
        w * 0.8,
        h * 0.2,
        h * 0.1,
        c,
        3,
      );
      fitted(
        p,
        label,
        0,
        -h * 0.04 + i * h * 0.25,
        w * 0.6,
        h * 0.12,
        inkOn(c),
      );
    });
  } else {
    disc(p, -w * 0.33, -h * 0.34, w * 0.07, RED);
    p.save();
    p.translate(w * 0.15, 0);
    line(-0.37, 0.34, 0.045);
    p.restore();
    box(p, -w * 0.4, -h * 0.22, w * 0.8, h * 0.46, w * 0.03, "#a9cbea", 0);
    thing(p, "cup", 0, h * 0.01, h * 0.34);
    line(0.31, 0.62);
    line(0.38, 0.44);
  }
}
/** The cards at the end are buttons. This puts a thing on each one. */
export const choose = (kinds: Thing[], host: Who): Scene => ({
  ends: 1.6,
  class: "over",
  draw(p, room, { t, life }) {
    kinds.forEach((kind, i) => {
      const c = room.at(`[data-pick="${i}"]`),
        s = min(c.h * 0.62, c.w * (c.w < 170 ? 0.27 : 0.33), 130),
        come = comes(t, 0.35 + i * 0.08, 0.5);
      if (come > 0)
        thing(
          p,
          kind,
          c.x + c.w - s * 0.68,
          c.y + c.h * 0.5 + 2 * sin(stirs(life) * 1.5 + i),
          s * come,
          sin(life * 1.1 + i * 2) * 0.07,
        );
    });
    const c = room.at(`[data-pick="${kinds.length}"]`),
      s = room.wide
        ? min(
            room.foot - room.at(".x").y - room.at(".x").h - 24,
            room.w * 0.3,
            380,
          )
        : c.h * 0.98,
      x = room.wide ? room.w * 0.23 : c.x + c.w - s * 0.56,
      foot = room.wide ? room.foot : c.y + c.h;
    above(p, foot - (room.wide ? 0 : 1), () =>
      rises(p, host, x, foot, s, t, 0.3, {
        gx: room.wide ? 0.6 * (1 - comes(t, 1.5, 0.5)) : 0,
        blink: blinks(life, 2),
      }),
    );
  },
});
