import {
  box,
  cloth,
  disc,
  loadPictures,
  loadStaff,
  slab,
  staff,
} from "@wrapped/draw";
import { thing } from "./felt";
import type { Explainer } from "./family";

/** The picture on the card in the sidebar: the felt room of the other cards, with three of the staff behind the desk. 720 by 480. */
export async function card_picture(
  { cast, card }: Explainer,
  assets: { wall: string; you: string },
): Promise<HTMLCanvasElement> {
  await Promise.all([
    loadPictures(assets.wall, assets.you),
    loadStaff([...cast, ...card.staff]),
  ]);
  const canvas = slab(720, 480),
    p = canvas.getContext("2d")!;
  p.fillStyle = cloth(p, card.wall);
  p.fillRect(0, 0, 720, 480);
  const light = p.createRadialGradient(150, 90, 40, 260, 200, 720);
  light.addColorStop(0, "#fff6e044");
  light.addColorStop(0.5, "#fff0");
  light.addColorStop(1, "#2a100050");
  p.fillStyle = light;
  p.fillRect(0, 0, 720, 480);
  // The room stands out of focus behind them.
  const back = slab(720, 480),
    q = back.getContext("2d")!;
  box(q, 372, 92, 92, 130, 8, "#6f6a66", 5);
  for (const y of [104, 146, 188]) {
    box(q, 381, y, 74, 30, 4, "#85807b", 0);
    box(q, 408, y + 10, 20, 7, 3, "#cdbfa9", 0);
  }
  box(q, 628, 128, 66, 92, 8, "#e6d9c4", 5);
  disc(q, 661, 106, 27, "#5f8fb5");
  for (const [x, y] of [
    [418, 62],
    [398, 74],
    [438, 72],
    [420, 46],
  ])
    disc(q, x, y, 15, "#4d7a45");
  box(q, 404, 76, 30, 20, 5, "#c98a4a", 0);
  const soft = slab(120, 80);
  soft.getContext("2d")!.drawImage(back, 0, 0, 120, 80);
  p.save();
  p.globalAlpha = 0.62;
  p.imageSmoothingQuality = "high";
  p.drawImage(soft, 0, 0, 720, 480);
  p.restore();
  card.staff.forEach((who, i) => {
    const k = [0, 2, 1][i];
    const at = card.staff[k],
      x = [424, 542, 656][k],
      size = k === 1 ? 208 : 168;
    staff(p, at, x, k === 1 ? 408 : 398, size, { gx: [0.35, 0, -0.35][k] });
    void who;
  });
  p.save();
  p.shadowColor = "#1a0c0488";
  p.shadowBlur = 26;
  p.shadowOffsetY = -3;
  box(p, 346, 384, 420, 130, 20, "#77716c", 0);
  p.restore();
  box(p, 346, 384, 420, 130, 20, "#77716c", 0);
  p.fillStyle = "#ffffff1c";
  p.beginPath();
  p.roundRect(352, 387, 420, 20, 10);
  p.fill();
  p.fillStyle = "#1a0c0426";
  p.fillRect(346, 420, 420, 90);
  [
    [430, 378, 84],
    [545, 382, 90],
    [656, 378, 84],
  ].forEach(([x, y, s], i) => {
    p.fillStyle = "#1a0c0440";
    p.beginPath();
    p.ellipse(x + 4, y + s * 0.4, s * 0.46, s * 0.1, 0, 0, 7);
    p.fill();
    thing(p, card.things[i], x, y, s, [-0.06, 0.03, 0.07][i]);
  });
  return canvas;
}
