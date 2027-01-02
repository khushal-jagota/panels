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
  inkOn,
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
  ALL,
  BLUE,
  GOLD,
  GREEN,
  INK,
  PAPER,
  PINK,
  RED,
  says,
  sheet,
  thing,
  type Scene,
  type Thing,
} from "../felt";

const { sin, cos, min, max, floor, abs, PI } = Math;
/** The same three Managers go through the whole story. */
export const BOSS: Who = {
  character: "centurion",
  eyes: "deadpan",
  colour: "colour-steel",
};
export const CAFE: Who = {
  character: "painter",
  eyes: "round",
  colour: "colour-2",
};
export const MONDAY: Who = {
  character: "owl",
  eyes: "deadpan",
  colour: "colour-6",
};
export const SITE: Who = {
  character: "daisy",
  eyes: "round",
  colour: "colour-gold",
};
export const CAST = [BOSS, CAFE, MONDAY, SITE];
export const SCENES = {
  /** Everything goes round The Boss. */
  boss: {
    ends: 2,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.7, art.h * 0.68, 600),
        x = art.x + art.w / 2,
        rx = min(art.w * 0.5 - size * 0.13, size * 0.86),
        ry = size * 0.32,
        mid = foot - size * 0.52,
        s = size * 0.29,
        turn = stirs(life) * 0.42;
      const one = (i: number) => {
        const a = turn + (i * TAU) / ALL.length;
        return {
          a,
          x: x + cos(a) * rx,
          y: mid + sin(a) * ry - size * 0.06 + sin(life * 1.7 + i * 2) * 5,
          near: sin(a),
        };
      };
      const put = (front: boolean) =>
        ALL.forEach((kind, i) => {
          const at = one(i),
            come = comes(t, 0.5 + i * 0.11, 0.5);
          if (at.near > 0 !== front || come <= 0) return;
          thing(
            p,
            kind,
            at.x,
            at.y - (1 - come) * size,
            s * (1 + at.near * 0.24) * come,
            sin(life * 1.3 + i) * 0.12,
          );
        });
      put(false);
      const eye = one(0);
      staff(p, BOSS, x, foot + (1 - comes(t, 0.05, 0.7)) * size * 1.1, size, {
        gx: clamp(cos(eye.a) * 0.85, -0.85, 0.85),
        gy: sin(eye.a) * 0.25,
        blink: blinks(life, 2),
      });
      put(true);
    },
  },
  /** Three of the things leave, and each one gets a Manager. */
  handover: {
    ends: 5.4,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.29, art.h * 0.6, 400),
        at = (f: number) => art.x + art.w * f,
        bx = at(wide ? 0.15 : 0.16),
        spots = [0.44, 0.665, 0.885].map(at),
        s = size * 0.44,
        go = [1.5, 2.3, 3.1],
        cast = [CAFE, MONDAY, SITE],
        top = foot - size * 1.03 - s * 0.55;
      const ring = (i: number, n: number) => {
        const a = life * 0.7 + (i * TAU) / n;
        return {
          x: bx + cos(a) * size * 0.36,
          y: foot - size * 1.33 + sin(a) * size * 0.2,
        };
      };
      stirs(life);
      const relief = go.reduce(
          (sum, when) => sum + sin(part(t, when, 0.35) * PI),
          0,
        ),
        next = go.findIndex((when) => t < when + 0.7);
      staff(p, BOSS, bx, foot + (1 - comes(t, 0.05, 0.6)) * size * 1.2, size, {
        hit: relief * 0.5,
        gx: next < 0 ? 0.5 * (1 - comes(t, 4.6, 0.4)) : t > 1.2 ? 0.8 : 0,
        gy: t < 1.2 ? -0.7 : -0.2,
        blink: blinks(life, 2),
      });
      cast.forEach((who, k) => {
        const up = comes(t, go[k] - 0.1, 0.5),
          got = go[k] + 0.75;
        staff(p, who, spots[k], foot + (1 - up) * size * 1.25, size, {
          gy: -0.75 * (1 - comes(t, got + 0.5, 0.5)),
          gx: -0.6 * (1 - goes(t, go[k], 0.7)),
          hit: sin(part(t, got - 0.05, 0.35) * PI) * 0.8,
          blink: blinks(life, k + 4),
        });
      });
      // The last one gets a whole part of the work, and not one thing.
      (["rocket", "chart"] as Thing[]).forEach((kind, k) => {
        const come = comes(t, 0.3 + k * 0.1, 0.4),
          v = both(part(t, go[2] + 0.3 + k * 0.3, 0.75)),
          a = life * 0.7 + (k + 0.5) * PI,
          side = k ? 0.62 : -0.62;
        thing(
          p,
          kind,
          mix(
            bx + cos(a) * size * 0.2,
            min(spots[2] + s * side, art.x + art.w - s * 0.56),
            v,
          ),
          mix(
            foot - size * 1.5 + sin(a) * size * 0.1,
            top - s * 0.86 + sin(life * 1.9 + k) * 4,
            v,
          ) -
            sin(v * PI) * size * 0.4,
          s * mix(0.66, 1, v) * come,
          sin(life + k) * 0.1 + side * 0.2 * v,
        );
      });
      ALL.slice(0, 5).forEach((kind, i) => {
        const from = ring(i, 5),
          come = comes(t, 0.25 + i * 0.08, 0.4);
        if (come <= 0) return;
        if (i > 2)
          return thing(
            p,
            kind,
            from.x,
            from.y,
            s * 0.74 * come,
            sin(life + i) * 0.15,
          );
        const v = both(part(t, go[i], 0.75)),
          down = top + sin(life * 1.9 + i) * 4 * v;
        thing(
          p,
          kind,
          mix(from.x, spots[i], v),
          mix(from.y, down, v) - sin(v * PI) * size * 0.5,
          s * mix(0.74, 1.16, v) * come,
          sin(life + i) * 0.1 + sin(v * PI) * 0.5,
        );
      });
    },
  },
  /** A café, built from its jobs. The Workers wear the look of their Manager, as in the app. */
  project: {
    ends: 7,
    class: "right",
    draw(p, { art, foot, wide, h: high }, { t, life }, look) {
      const fw = min(art.w * 0.6, art.h * (wide ? 0.86 : 0.8), 620),
        fh = min(fw * 0.4, art.h * 0.225),
        left = art.x + (wide ? art.w * 0.06 : 18),
        size = wide
          ? min(fw * 0.74, art.h * 0.46)
          : min(art.w - fw - 18, fw * 0.8, art.h * 0.7),
        mx = wide ? left + fw + size * 0.62 : art.x + art.w - size * 0.44,
        tiny = fw * 0.2,
        top = foot - fh * 2 - fh * 0.62;
      const jobs: [string, number, number, string][] = [
          ["Permit", 0, 0, BLUE],
          ["Suppliers", 1, 0, "#7a1f33"],
          ["Menu", 0, 1, RED],
          ["Website", 1, 1, GREEN],
        ],
        start = (i: number) => 0.7 + i * 0.95,
        far = art.x + art.w + tiny,
        open = comes(t, 5.9, 0.4);
      // The Workers stand on the roof at the end.
      for (let i = 0; i < 5; i++) {
        const up = comes(t, 5.7 + i * 0.08, 0.45);
        if (up > 0)
          staff(
            p,
            CAFE,
            left + fw * (0.14 + i * 0.18),
            top + fh * 0.12 + (1 - up) * tiny * 1.3,
            tiny,
            {
              blink: blinks(life, i + 11),
              gx: (2 - i) * 0.3,
              hit: max(0, sin(life * 5 - i * 0.9)) * 0.12 * (t < 9 ? 1 : 0),
            },
          );
      }
      const shop = (
        label: string,
        column: number,
        row: number,
        colour: string,
        x: number,
        y: number,
      ) => {
        box(p, x, y, fw / 2 - 3, fh - 4, 7, colour, 5);
        stitch(p, x, y, fw / 2 - 3, fh - 4, 7, "#fff3e2aa", 6, 1.5);
        fitted(
          p,
          label,
          x + fw / 4,
          y + fh / 2 - 1,
          fw * 0.37,
          fh * 0.44,
          inkOn(colour),
        );
        void column;
        void row;
      };
      const place = (i: number) => ({
        x: left + (jobs[i][1] * fw) / 2,
        y: foot - (jobs[i][2] + 1) * fh,
      });
      const walker = (
        i: number,
        carry: (x: number, y: number) => void,
        to: number,
        high_: number,
      ) => {
        const walk = part(t, start(i), 0.8),
          lift = goes(t, start(i) + 0.75, 0.45),
          gone = part(t, start(i) + 1.15, 0.6);
        if (walk <= 0) return;
        const x = mix(far, to, out(walk)),
          step = walk < 1 || (gone > 0 && gone < 1) ? abs(sin(t * 16)) * 5 : 0;
        if (gone < 1)
          staff(p, CAFE, x, foot - step + gone * tiny * 1.4, tiny, {
            gx: -0.7,
            gy: lift > 0 ? -0.8 : 0,
          });
        carry(x, mix(foot - tiny * 0.9 - fh - step, high_, lift));
      };
      jobs.forEach(([label, column, row, colour], i) => {
        const to = place(i),
          done = t > start(i) + 1.2;
        if (done) shop(label, column, row, colour, to.x, to.y);
      });
      p.save();
      p.beginPath();
      p.rect(0, 0, 9999, foot);
      p.clip();
      jobs.forEach(([label, column, row, colour], i) => {
        if (t <= start(i) + 1.2)
          walker(
            i,
            (x, y) => shop(label, column, row, colour, x - fw / 4, y),
            place(i).x + fw / 4,
            place(i).y,
          );
        else if (t < start(i) + 1.8)
          walker(i, () => {}, place(i).x + fw / 4, place(i).y);
      });
      p.restore();
      // The awning comes last, with the day itself.
      const drop = comes(t, 4.7, 0.6),
        y = top + fh * 0.1 - (1 - drop) * (foot + 60);
      if (drop > 0) {
        const aw = fw + 26,
          n = 8,
          cell = aw / n,
          ah = fh * 0.6;
        for (let i = 0; i < n; i++) {
          p.save();
          p.translate(left - 13 + i * cell, y);
          p.fillStyle = "rgba(8,4,12,.25)";
          p.beginPath();
          p.roundRect(0, 4, cell + 1, ah, [0, 0, cell / 2, cell / 2]);
          p.fill();
          p.fillStyle = cloth(p, i % 2 ? PAPER : look.a);
          p.beginPath();
          p.roundRect(0, 0, cell + 1, ah, [0, 0, cell / 2, cell / 2]);
          p.fill();
          p.restore();
        }
        const sw = fw * 0.62,
          sh = fh * 0.5;
        box(p, left + fw / 2 - sw / 2, y - sh * 0.2, sw, sh, 8, INK, 4);
        stitch(
          p,
          left + fw / 2 - sw / 2,
          y - sh * 0.2,
          sw,
          sh,
          8,
          GOLD,
          5,
          1.4,
        );
        fitted(
          p,
          open > 0.5 ? "Open!" : "Opening night",
          left + fw / 2,
          y + sh * 0.3,
          sw * 0.86,
          sh * 0.7,
          open > 0.5 ? GOLD : PAPER,
        );
      }
      const nods =
        [0, 1, 2, 3].reduce(
          (sum, i) => sum + sin(part(t, start(i) + 1.15, 0.3) * PI),
          0,
        ) + sin(part(t, 5.2, 0.35) * PI);
      staff(p, CAFE, mx, foot + (1 - comes(t, 0.1, 0.6)) * size * 1.1, size, {
        gx: -0.8 * (1 - comes(t, 6.4, 0.4)),
        gy: -0.1,
        hit: min(1, nods) * 0.6,
        blink: blinks(life, 5),
      });
      void high;
    },
  },
  /** The days go by while it sleeps. On Monday it wakes up and the work is there. */
  recurring: {
    ends: 7.3,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const cw = min(art.w * 0.46, art.h * (wide ? 0.5 : 0.48), 420),
        ch = cw * 0.92,
        x = art.x + art.w * (wide ? 0.3 : 0.28),
        slab = clamp(cw * 0.135, 19, 34),
        top = foot - slab * 4 - ch - (wide ? 50 : 20),
        size = min(art.w * 0.5, art.h * 0.62, 440),
        ox = art.x + art.w * 0.74;
      const WEEK = 1.95,
        first = 0.9,
        n = 4,
        clock = clamp((t - first) / WEEK, 0, n - 1),
        week = floor(clock),
        inside = clock - week,
        rolls = week < n - 1 ? clamp((inside - 0.45) / 0.5) : 0,
        day = min(6, floor(rolls * 7)),
        flip = rolls > 0 && rolls < 1 ? (rolls * 7) % 1 : 0,
        number = 4 + week * 7 + day,
        awake = t < first ? 0 : day ? 0 : 1;
      const names = [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ],
        come = comes(t, 0.1, 0.6),
        cy = top - (1 - come) * (top + ch + 40);
      for (const at of [-0.3, 0.3]) {
        p.strokeStyle = look.stitch;
        p.lineWidth = 3;
        p.beginPath();
        p.moveTo(x + cw * at, cy + 6);
        p.lineTo(x, cy - 34);
        p.stroke();
      }
      disc(p, x, cy - 34, 6, GOLD, 2);
      box(p, x - cw / 2, cy, cw, ch, 12, PAPER, 7);
      const head = ch * 0.3;
      box(p, x - cw / 2, cy, cw, head, 12, day ? "#6790a1" : RED, 0);
      fitted(
        p,
        names[day],
        x,
        cy + head / 2,
        cw * 0.82,
        head * 0.68,
        "#fff6e2",
      );
      words(p, String(number), x, cy + ch * 0.83, ch * 0.52, INK);
      if (flip > 0 && flip < 0.8) {
        p.save();
        p.translate(x, cy + head);
        p.scale(1, 1 - flip * 1.25);
        p.globalAlpha = 0.96;
        p.fillStyle = cloth(p, PAPER);
        p.fillRect(-cw / 2, 0, cw, ch - head);
        p.restore();
      }
      for (let i = 0; i < n; i++) {
        const made = first + i * WEEK + (i ? 0.05 : 0.15),
          v = part(t, made, 0.6);
        if (v <= 0) continue;
        const e = both(v),
          w = cw * 1.02,
          sy = foot - (i + 1) * slab;
        p.save();
        p.translate(
          mix(ox - size * 0.2, x, e),
          mix(foot - size * 0.5, sy + slab / 2, e) - sin(v * PI) * size * 0.45,
        );
        p.rotate((1 - e) * 0.5);
        p.scale(mix(0.4, 1, e), mix(0.4, 1, e));
        const c = i % 2 ? "#a3dbe5" : PAPER;
        box(p, -w / 2 + (chance(i) - 0.5) * 8, -slab / 2, w, slab - 2, 4, c, 3);
        words(
          p,
          `Monday ${4 + i * 7} January`,
          0,
          slab * 0.2,
          slab * 0.58,
          INK,
          "center",
          "sans",
        );
        p.restore();
      }
      const since = (t - first) % WEEK,
        hop =
          awake && t < first + WEEK * 3.3 ? sin(part(since, 0, 0.35) * PI) : 0;
      staff(p, MONDAY, ox, foot + (1 - comes(t, 0.2, 0.6)) * size * 1.1, size, {
        blink: awake ? blinks(life, 4) : 1,
        hit: hop * 0.9,
        gx: awake ? -0.6 * (1 - comes(t, 7, 0.3)) : 0,
        gy: 0.1,
      });
      if (!awake)
        for (let i = 0; i < 3; i++) {
          const v = (stirs(life) * 0.9 + i / 3) % 1;
          p.save();
          p.globalAlpha = sin(v * PI);
          words(
            p,
            "z",
            ox + size * (0.3 + 0.12 * i * v),
            foot - size * (0.86 + v * 0.32),
            size * (0.09 + 0.05 * v),
            look.fg,
          );
          p.restore();
        }
    },
  },
  /** A garden is never done. One plant hangs its head, and it gets help. */
  area: {
    ends: 7,
    class: "right",
    draw(p, { art, foot, wide, w: full }, { t, life }, look) {
      const w = min(art.w - (wide ? 40 : 24), 720),
        left = art.x + (art.w - w) / 2,
        bed = min(art.h * 0.2, 92),
        rim = foot - bed,
        tall = min(art.h * 0.56, w * 0.74),
        size = min(art.w * 0.42, tall * 0.86, 400),
        cell = w / 4;
      const day = (stirs(life) / 11 + 0.2) % 2,
        arc = day % 1,
        sun = day < 1;
      p.save();
      p.beginPath();
      p.rect(art.x - (wide ? art.x : 0), 0, art.w + (wide ? art.x : 0), foot);
      p.clip();
      disc(
        p,
        art.x + art.w * (arc * 1.3 - 0.15),
        art.y + art.h * 0.34 - sin(arc * PI) * art.h * 0.26,
        min(art.w * 0.09, 50),
        sun ? GOLD : PAPER,
        4,
      );
      p.restore();
      const sick = goes(t, 2.3, 0.7) * (1 - goes(t, 4.5, 0.7)),
        idea = comes(t, 5.5, 0.8),
        at = (i: number) => left + cell * (i + 0.5),
        from = at(0) + cell * 0.5,
        mx = mix(from, at(1) + cell * 0.56, goes(t, 2.9, 0.9)),
        walk = part(t, 2.9, 0.9),
        pours = part(t, 3.7, 1.1);
      const flowers = [RED, "#7a3ba0", PINK, GOLD];
      for (let i = 0; i < 4; i++) {
        const grow = i === 3 ? idea : comes(t, 0.5 + i * 0.2, 1.1),
          bad = i === 2 ? sick : 0,
          h = tall * [0.72, 0.9, 0.8, 0.5][i] * grow * (1 - bad * 0.25),
          sway = sin(life * 1.2 + i * 1.7) * 4,
          x = at(i),
          hx = x + sway + bad * cell * 0.28,
          hy = rim + 8 - h + bad * h * 0.3;
        if (grow <= 0) continue;
        p.strokeStyle = cloth(p, bad > 0.5 ? "#8a7a3a" : GREEN);
        p.lineWidth = 8;
        p.lineCap = "round";
        p.beginPath();
        p.moveTo(x, rim + 10);
        p.quadraticCurveTo(x - 2, rim - h * 1.05, hx, hy);
        p.stroke();
        for (const side of [-1, 1]) {
          p.save();
          p.translate(x + sway * 0.3, rim - h * (side > 0 ? 0.3 : 0.46));
          p.rotate(side * (-0.5 + bad * 0.9));
          p.fillStyle = cloth(p, bad > 0.5 ? "#a3934a" : "#4d9a5a");
          p.beginPath();
          p.ellipse(side * h * 0.15, 0, h * 0.15, h * 0.065, 0, 0, TAU);
          p.fill();
          p.restore();
        }
        const r = min(cell * 0.17, 30) * (0.55 + 0.45 * grow);
        p.save();
        p.translate(hx, hy);
        p.rotate(bad * 1.1 + sin(life + i) * 0.05);
        for (let k = 0; k < 7; k++) {
          const a = (k * TAU) / 7;
          disc(
            p,
            cos(a) * r,
            sin(a) * r,
            r * 0.58,
            bad > 0.5 ? "#a89a6a" : flowers[i],
            1,
          );
        }
        disc(p, 0, 0, r * 0.66, i === 3 ? RED : GOLD);
        p.restore();
      }
      staff(
        p,
        SITE,
        mx,
        rim +
          size * 0.2 +
          (1 - comes(t, 0.1, 0.6)) * size * 1.2 -
          (walk > 0 && walk < 1 ? abs(sin(t * 13)) * 7 : 0),
        size,
        {
          gx: t < 2.6 ? sin(t * 2) * 0.5 : 0.7 * (1 - comes(t, 6.6, 0.4)),
          gy: 0.5 * (1 - comes(t, 6.6, 0.4)),
          blink: blinks(life, 6),
          hit: sin(part(t, 4.9, 0.4) * PI) * 0.7,
        },
      );
      if (pours > 0 && pours < 1) {
        const show = min(1, pours * 6, (1 - pours) * 6),
          cx = at(2) - cell * 0.32,
          cy = rim - tall * 0.78;
        p.save();
        p.globalAlpha = show;
        for (let i = 0; i < 9; i++) {
          const v = (t * 1.9 + chance(i)) % 1;
          disc(
            p,
            cx + cell * 0.36 + chance(i + 5) * 26 + v * 8,
            cy + v * tall * 0.74,
            3.4,
            "#3f86d8",
          );
        }
        p.translate(cx, cy);
        p.rotate(0.42);
        p.strokeStyle = cloth(p, BLUE);
        p.lineWidth = 7;
        p.beginPath();
        p.arc(-20, 0, 17, PI / 2, PI * 1.5);
        p.stroke();
        p.beginPath();
        p.moveTo(14, 6);
        p.lineTo(42, -14);
        p.stroke();
        box(p, -22, -20, 42, 40, 7, BLUE, 3);
        p.restore();
      }
      box(p, left, rim, w, bed + 10, 10, "#7a4a20", 6);
      p.fillStyle = cloth(p, "#3a2413");
      p.beginPath();
      p.roundRect(left + 7, rim - 4, w - 14, 12, 6);
      p.fill();
      ["The app", "Website", "Tests", "New idea"].forEach((name, i) => {
        const turn = i === 2 ? goes(t, 2.3, 0.4) + goes(t, 4.7, 0.4) : 0,
          side = floor(turn + 0.5),
          label = i === 2 ? ["Tests", "A bug", "Fixed"][side] : name,
          come = i === 3 ? idea : comes(t, 0.3, 0.5),
          c =
            i === 2 && side === 1
              ? RED
              : i === 2 && side === 2
                ? GREEN
                : i === 3
                  ? GOLD
                  : PAPER;
        if (come <= 0) return;
        const sw = cell - 10,
          sh = bed * 0.5;
        p.save();
        p.translate(at(i), rim + 13 + sh / 2);
        p.scale(come, come * max(0.04, abs(cos(turn * PI))));
        box(p, -sw / 2, -sh / 2, sw, sh, 6, c, 3);
        stitch(p, -sw / 2, -sh / 2, sw, sh, 6, "#8a6a3a88", 3.5, 1.2);
        fitted(p, label, 0, 0, sw * 0.82, sh * 0.62, inkOn(c));
        p.restore();
      });
      void look;
    },
  },
  /** The person says it once. The next one is right from the start. */
  memory: {
    ends: 6.8,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.33, art.h * 0.62, 400),
        ox = art.x + art.w * (wide ? 0.2 : 0.19),
        px = art.x + art.w * (wide ? 0.83 : 0.82),
        x = art.x + art.w * 0.51,
        w = min(art.w * 0.27, art.h * 0.5, 300),
        long = min(art.h * 0.98, w * 3.3),
        short = w * 1.05,
        cut = goes(t, 2.5, 0.6),
        next = goes(t, 3.7, 0.5),
        again = comes(t, 4.5, 0.6),
        lift = 8;
      staff(
        p,
        MONDAY,
        ox,
        foot + (1 - comes(t, 0.05, 0.6)) * size * 1.1,
        size,
        {
          gx: t > 1.3 && t < 2 ? 0.8 : 0.5 * (1 - comes(t, 6, 0.4)),
          gy: t > 1.9 && t < 2.9 ? 0.8 : 0,
          hit: sin(part(t, 2, 0.4) * PI) * 0.6,
          blink: blinks(life, 4),
        },
      );
      person(p, px, foot + (1 - comes(t, 0.15, 0.6)) * size, size, {
        gx: -0.8 * (1 - comes(t, 6.1, 0.4)),
        gy: t < 1 ? -0.6 * goes(t, 0.7, 0.3) : 0,
        blink: max(
          blinks(life, 3),
          sin(part(t, 1, 0.25) * PI),
          sin(part(t, 5.5, 0.3) * PI),
        ),
      });
      const up = comes(t, 0.35, 0.8),
        h = mix(long, short, cut);
      if (up > 0 && next < 1) {
        p.save();
        p.globalAlpha = 1 - next;
        sheet(
          p,
          x,
          foot - lift - h * up - next * art.h * 0.3,
          w,
          h * up,
          "Monday 4",
        );
        p.restore();
      }
      if (again > 0)
        sheet(
          p,
          mix(ox + size * 0.3, x, again),
          foot - lift - short * again,
          w,
          short * again,
          "Monday 11",
        );
      const tick = comes(t, 5.4, 0.4);
      if (tick > 0) {
        p.save();
        p.translate(x + w * 0.42, foot - lift - w * 0.2);
        p.scale(tick, tick);
        disc(p, 0, 0, w * 0.16, GREEN, 3);
        p.strokeStyle = PAPER;
        p.lineWidth = w * 0.045;
        p.lineCap = p.lineJoin = "round";
        p.beginPath();
        p.moveTo(-w * 0.07, 0);
        p.lineTo(-w * 0.02, w * 0.055);
        p.lineTo(w * 0.075, -w * 0.06);
        p.stroke();
        p.restore();
      }
      const bw = min(art.x + art.w - 10 - (x + w / 2 + 8), size * 0.95 + 60),
        bh = clamp(size * 0.3, 38, 84);
      says(
        p,
        "Shorter, please",
        clamp(px, art.x + bw / 2, art.x + art.w - bw / 2 - 10),
        foot - size - 20,
        bw,
        bh,
        comes(t, 1.1, 0.35) * (1 - goes(t, 3.6, 0.3)),
        px,
      );
      const nb = size * 0.94,
        nh = size * 0.36,
        write = part(t, 1.9, 0.6),
        show = comes(t, 1.6, 0.4);
      if (show > 0) {
        const ny = foot - nh + (1 - show) * nh * 1.3;
        p.save();
        p.beginPath();
        p.rect(0, 0, 9999, foot);
        p.clip();
        box(p, ox - nb / 2, ny, nb, nh + 10, 7, GOLD, 5);
        p.beginPath();
        p.rect(ox - nb / 2, ny, nb * (0.1 + 0.9 * write), nh);
        p.clip();
        fitted(p, "Keep it short", ox, ny + nh / 2, nb * 0.84, nh * 0.6, INK);
        p.restore();
      }
    },
  },
  /** All the sheets go to the Manager. One goes on to the person. */
  reads: {
    ends: 6.4,
    band: true,
    draw(p, { art, foot, wide }, { t, life }, look) {
      const size = min(art.w * 0.42, art.h * 0.8, 480),
        mx = art.x + art.w * 0.47,
        me = min(art.w * 0.28, art.h * 0.6, 340),
        px = wide ? art.x + art.w * 0.84 : art.x + art.w - me * 0.56,
        tiny = min(size * 0.36, art.w * 0.14),
        n = 12,
        w = size * 0.2,
        h = w * 1.3,
        pile = size * 0.5,
        rack = wide ? art.x + art.w * 0.06 : art.x;
      const worker = (i: number) => ({
          x: rack + tiny * (0.62 + (i % 2) * 0.95),
          y: foot - floor(i / 2) * tiny * 1.02,
        }),
        when = (i: number) => 0.6 + i * 0.27;
      for (let i = 5; i >= 0; i--) {
        const at = worker(i),
          up = comes(t, 0.1 + i * 0.06, 0.5),
          throws = [0, 6].reduce(
            (sum, k) => sum + sin(part(t, when(i + k) - 0.1, 0.35) * PI),
            0,
          );
        if (i > 1) box(p, rack, at.y, tiny * 2.3, 7, 3, look.b, 3);
        staff(p, CAFE, at.x, at.y + (1 - up) * tiny * (1 + i), tiny, {
          alpha: up,
          hit: throws,
          gx: 0.8,
          blink: blinks(life, i + 12),
        });
      }
      const hits = Array.from({ length: n }, (_, i) =>
          sin(part(t, when(i) + 0.55, 0.2) * PI),
        ).reduce((a, b) => a + b, 0),
        call = goes(t, 4.7, 0.8);
      staff(p, CAFE, mx, foot + (1 - comes(t, 0.1, 0.6)) * size * 1.1, size, {
        gx: t < 4.3 ? -0.5 + sin(t * 6) * 0.25 : 0.7 * (1 - comes(t, 6, 0.4)),
        gy: t < 4.3 ? 0.6 : 0,
        hit: min(1, hits) * 0.25,
        blink: max(blinks(life, 5), sin(part(t, 4.2, 0.3) * PI)),
      });
      person(p, px, foot + (1 - comes(t, 0.2, 0.6)) * me, me, {
        gx: -0.8 * (1 - comes(t, 6.1, 0.3)),
        gy: t > 4.6 ? -0.5 * (1 - comes(t, 6.1, 0.3)) : 0,
        blink: blinks(life, 3),
      });
      for (let i = 0; i < n; i++) {
        const v = part(t, when(i), 0.6);
        if (v <= 0) continue;
        const from = worker(i % 6),
          e = out(v),
          x = mix(from.x, mx + (chance(i) - 0.5) * size * 0.14, e),
          y =
            mix(from.y - tiny * 0.7, foot - 5 - i * size * 0.021, e) -
            sin(v * PI) * art.h * 0.3;
        p.save();
        p.translate(x, y);
        p.rotate((1 - e) * 3 + (chance(i + 8) - 0.5) * 0.1);
        if (v < 0.8) box(p, -w / 2, -h / 2, w, h, 3, PAPER, 2);
        else
          box(
            p,
            -pile / 2,
            -size * 0.02,
            pile,
            size * 0.026,
            2,
            i % 3 ? PAPER : "#e6d4ac",
            2,
          );
        p.restore();
      }
      const shown = comes(t, 4.2, 0.35);
      if (shown > 0) {
        const tw = min(art.w * 0.4, me * 1.05 + 40),
          th = tw * 0.36,
          x = clamp(
            mix(mx, px, call),
            art.x + tw / 2,
            art.x + art.w - tw / 2 - 10,
          ),
          y =
            mix(foot - size * 0.5, foot - me - th * 0.5 - 12, call) -
            sin(call * PI) * size * 0.5;
        p.save();
        p.translate(x, y);
        p.rotate(sin(call * PI) * 0.3 + sin(stirs(life) * 1.8) * 0.02);
        p.scale(shown, shown);
        box(p, -tw / 2, -th / 2, tw, th, 9, GOLD, 6);
        stitch(p, -tw / 2, -th / 2, tw, th, 9, "#7a4a10", 6, 1.6);
        fitted(p, "Which menu?", 0, 0, tw * 0.8, th * 0.6, INK);
        p.restore();
      }
      void wide;
    },
  },
  /** The Manager stands behind, and the person talks with a Worker. */
  direct: {
    ends: 4.6,
    band: true,
    draw(p, { art, foot, wide }, { t, life }) {
      const size = min(art.w * 0.36, art.h * 0.62, 380),
        x = art.x + art.w * 0.5,
        px = art.x + art.w * (wide ? 0.78 : 0.8),
        wx = art.x + art.w * (wide ? 0.22 : 0.2),
        me = size * 0.96,
        bw = min(art.w * 0.46, 380),
        bh = clamp(size * 0.22, 38, 74),
        low = foot - size - 18,
        turn = t < 2.4;
      staff(
        p,
        CAFE,
        x,
        foot + (1 - comes(t, 0.05, 0.6)) * size + size * 0.36,
        size * 0.84,
        {
          dim: 0.25,
          gx: (turn ? 1 : -1) * 0.8 * (1 - comes(t, 4, 0.4)),
          gy: 0.2,
          blink: blinks(life, 5),
        },
      );
      staff(
        p,
        CAFE,
        wx,
        foot + (1 - comes(t, 0.2, 0.6)) * size * 1.1,
        size * 0.9,
        {
          gx: 0.8 * (1 - comes(t, 4.1, 0.4)),
          blink: blinks(life, 8),
          hit: t > 2.4 && t < 3.3 ? max(0, sin(t * 13)) * 0.5 : 0,
        },
      );
      person(p, px, foot + (1 - comes(t, 0.3, 0.6)) * me, me, {
        gx: -0.8 * (1 - comes(t, 4.1, 0.4)),
        blink: blinks(life, 3),
      });
      says(
        p,
        "How is the menu?",
        clamp(px, art.x + bw / 2, art.x + art.w - bw / 2 - 10),
        low,
        bw,
        bh,
        comes(t, 1, 0.35),
        px,
      );
      says(
        p,
        "Two dishes to go",
        clamp(wx, art.x + bw / 2 + 10, art.x + art.w),
        low - bh - 24,
        bw,
        bh,
        comes(t, 2.4, 0.35),
        wx,
      );
    },
  },
} satisfies Record<string, Scene>;
