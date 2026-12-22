import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type { ClientIdentity } from '../client_versions/contracts.ts';
import { raw_header_map } from '../core/http/middleware.ts';
import { live_method, live_report, type LiveRequest, type LiveResponse } from './contracts.ts';

export function live_requests(app: FastifyInstance, upgrade: IncomingMessage) {
  const headers = raw_header_map(upgrade);
  const origin = upgrade.headers.origin;
  if (
    !origin ||
    headers.has('authorization') ||
    [...headers.keys()].some((key) => key.startsWith('x-plan-'))
  )
    return null;
  const forwarded = upgrade.headers['x-forwarded-proto'];
  const login = upgrade.headers['tailscale-user-login'];
  return async (client: ClientIdentity, request: LiveRequest): Promise<LiveResponse> => {
    const { id, path, body, sha } = request;
    const method = typeof path === 'string' && live_method(path);
    if (
      !method ||
      (method === 'POST' ? typeof body !== 'string' : body !== undefined) ||
      (sha !== undefined && typeof sha !== 'string')
    )
      throw new Error('Invalid live request');
    const response = await app.inject({
      method,
      url: path,
      remoteAddress: upgrade.socket.remoteAddress,
      headers: {
        host: upgrade.headers.host,
        ...(forwarded ? { 'x-forwarded-proto': forwarded } : {}),
        origin,
        ...(login ? { 'tailscale-user-login': login } : {}),
        'x-panels-client': JSON.stringify(client),
        ...(sha === undefined ? {} : { 'x-panels-app-sha': sha }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      payload: body,
    });
    // Runtime reports can change independently of database revisions, so always ask the service.
    if (response.statusCode === 200 && live_report(path)) {
      const digest = createHash('sha256').update(response.rawPayload).digest('base64url');
      if (request.known === digest) return { id, status: 304, body: '' };
      return { id, status: 200, body: response.body, digest };
    }
    return {
      id,
      status: response.statusCode,
      body: response.body,
      ...(response.headers['x-panels-write-admitted'] === 'false' ? { refused: true } : {}),
    };
  };
}
