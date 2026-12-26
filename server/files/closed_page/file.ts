import type { FastifyReply, FastifyRequest } from 'fastify';
import { file_type, is_playlist } from '../mime.ts';
import { close_answer } from './index.ts';

/** Nothing in the file runs or loads. */
const POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

/** Whether the file goes out as text: code, and a page or a drawing that opens alone. */
export function is_text(request: FastifyRequest, media_type: string): boolean {
  if (/javascript|ecmascript|css|mpegurl/i.test(media_type)) return true;
  const place = request.headers['sec-fetch-dest'];
  return (
    /html|xml/i.test(media_type) &&
    (place
      ? !/^(?:image|empty)$/.test(String(place))
      : /text\/html/.test(request.headers.accept ?? ''))
  );
}

/**
 * Prepare the answer with a file of an agent that asks first. False for a playlist that a player
 * asks for: it opens as text only, because it names other addresses. `media_type` is what the
 * sender of a file in a message says.
 */
export function close_file(
  request: FastifyRequest,
  reply: FastifyReply,
  name: string,
  media_type = file_type(name).mime,
): boolean {
  // A picture or a film runs nothing, and the header would stop its own load.
  if (!/^(?:image\/(?!svg)|audio\/|video\/)/i.test(media_type)) {
    close_answer(request, reply);
    // A person opens the PDF in their own program.
    if (/^application\/pdf/i.test(media_type)) reply.header('content-disposition', 'attachment');
    else reply.header('content-security-policy', POLICY);
  }
  return (
    !(is_playlist(name) || /mpegurl/i.test(media_type)) ||
    /^(?:document|iframe)$/.test(String(request.headers['sec-fetch-dest']))
  );
}
