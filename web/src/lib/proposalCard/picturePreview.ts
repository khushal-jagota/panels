import { chatMediaPreviewHref, readChatMediaPreview } from "../chatMediaPreview";
import { measureLocalMedia } from "../mediaFrame";
import { blobData, pictureData } from "./filedHtml";
import type { CardPicture } from "./pictures";

export function designPreview({ href, bytes }: Pick<CardPicture, "href" | "bytes">): string | null {
  if (!bytes || bytes < 200 * 1024) return null;
  const preview = chatMediaPreviewHref(href);
  if (!preview) return null;
  if (/\.jpe?g$/i.test(href)) return preview;
  return /\.(png|webp)$/i.test(href) ? preview + "?card=1" : null;
}

export async function designPicture(item: CardPicture, signal: AbortSignal) {
  const href = designPreview(item);
  if (href) {
    const preview = await readChatMediaPreview(href, signal).catch(() => null);
    if (preview) {
      const data = await blobData(preview.blob);
      const size = await measureLocalMedia(data, "image");
      if (size) return { data, size, preview: true };
    }
  }
  signal.throwIfAborted();
  const data = await pictureData(item.href, signal);
  return { data, size: await measureLocalMedia(data, "image"), preview: false };
}
