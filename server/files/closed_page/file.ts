import type { FastifyReply, FastifyRequest } from 'fastify';
import { file_type, is_playlist } from '../mime.ts';
import { close_answer } from './index.ts';

/** Nothing in the file runs or loads. */
const POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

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
    // The browser has its own page for a PDF, which cannot run in a sandbox.
    if (media_type !== 'application/pdf') reply.header('content-security-policy', POLICY);
  }
  return (
    !(is_playlist(name) || /mpegurl/i.test(media_type)) ||
    /^(?:document|iframe)$/.test(String(request.headers['sec-fetch-dest']))
  );
}
