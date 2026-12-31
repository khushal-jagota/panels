import type { TelegramFile, TelegramMessage } from '../contracts.ts';

export function message_text(message: TelegramMessage): string {
  const { text, caption, contact, location, venue, forward_origin } = message;
  const parts = [
    text ?? caption,
    contact &&
      `Contact: ${[contact.first_name, contact.last_name, contact.phone_number].filter(Boolean).join(' ')}`,
    venue && `Place: ${venue.title}, ${venue.address}`,
    location && `Location: ${location.latitude}, ${location.longitude}`,
  ].filter(Boolean);
  const words = parts.join('\n');
  return forward_origin ? `Forwarded:\n\n${words}`.trim() : words;
}
export function message_files(message: TelegramMessage): TelegramFile[] {
  const { photo, document, voice, audio, video, video_note, animation, sticker } = message;
  // An animation comes as a document too.
  const media = animation ?? document ?? voice ?? audio ?? video ?? video_note ?? sticker;
  const picture = photo?.at(-1);
  const found = media ?? picture;
  if (!found) return [];
  const name =
    found.file_name ??
    (picture
      ? 'picture.jpg'
      : voice
        ? 'voice-note.ogg'
        : sticker
          ? `sticker.${sticker.is_animated ? 'tgs' : sticker.is_video ? 'webm' : 'webp'}`
          : audio
            ? 'audio.mp3'
            : 'video.mp4');
  return [
    {
      file_id: found.file_id,
      name,
      ...(found.file_size === undefined ? {} : { size: found.file_size }),
      ...(voice ? { voice: voice.mime_type ?? 'audio/ogg' } : {}),
    },
  ];
}
/** A word such as `/stop`, also as `/stop@name_of_the_bot`, and the words after it. */
export function command_of(text: string): { name: string; rest: string } | null {
  const [, name, rest] = /^\/(\w+)(?:@\w+)?(?:\s+([^]*))?$/.exec(text) ?? [];
  return name === undefined ? null : { name: name.toLowerCase(), rest: rest ?? '' };
}
