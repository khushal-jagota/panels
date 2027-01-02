import type { Box } from "./picture";

export type PictureRequest = { image: ImageBitmap; box: Box; crop: boolean; region?: Box; scale: number };

self.onmessage = async ({ data }: MessageEvent<PictureRequest>) => {
  const { image, box, crop, region, scale } = data;
  try {
    const out = crop ? box : region ?? { x: 0, y: 0, w: image.width, h: image.height };
    const canvas = new OffscreenCanvas(out.w, out.h);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, out.x, out.y, out.w, out.h, 0, 0, out.w, out.h);
    image.close();
    if (!crop) {
      ctx.translate(-out.x, -out.y);
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, 5*scale);
      ctx.strokeStyle = "white"; ctx.lineWidth = 5*scale; ctx.stroke();
      ctx.strokeStyle = "#2059e9"; ctx.lineWidth = 2.5*scale; ctx.stroke();
    }
    self.postMessage(await canvas.convertToBlob({ type: "image/png" }));
  } catch {
    self.postMessage(null);
  }
};
