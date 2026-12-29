import { chatMediaPreviewHref, readChatMediaPreview } from "../chatMediaPreview";
import { measureLocalMedia } from "../mediaFrame";
import { blobData, pictureData } from "./filedHtml";

// A preview is a single frame. Keep the original for formats that can move or carry transparency.
export function designPreview(address: string): string | null {
  return /\.jpe?g$/i.test(address) ? chatMediaPreviewHref(address) : null;
}

export async function designPicture(address: string, signal: AbortSignal) {
  const href = designPreview(address);
  if (href) {
    const preview = await readChatMediaPreview(href, signal).catch(() => null);
    if (preview) {
      const data = await blobData(preview.blob);
      const size = await measureLocalMedia(data, "image");
      // A smaller picture already fits. Do not lose detail by encoding it a second time.
      if (size && Math.max(size.width, size.height) === 640) return { data, size, preview: true };
    }
  }
  signal.throwIfAborted();
  const data = await pictureData(address, signal);
  return { data, size: await measureLocalMedia(data, "image"), preview: false };
}
