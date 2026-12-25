import { answer, log_fault, unavailable } from './common.ts';
import type { Services } from './contracts.ts';
import { delete_pass, put_pass } from './passes.ts';
import { APP_TOPIC, CARD_TOPIC, pauses_ok, send } from './sending.ts';

const PASS_PATH = /^\/v1\/passes\/([a-f0-9]{32})$/;

/** One network owns a whole IPv6 /64, so only that half counts. */
export function network_of(address: string): string {
  if (!address.includes(':')) return address;
  const [head, tail] = address.toLowerCase().split('::');
  const groups = (part = '') => (part ? part.split(':') : []);
  const zeros = Array(Math.max(0, 8 - groups(head).length - groups(tail).length)).fill('0');
  return [...groups(head), ...(tail === undefined ? [] : zeros), ...groups(tail)]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

async function health(services: Services, now: number): Promise<Response> {
  const [pauses, sender] = await Promise.all([
    pauses_ok(services.database, now).catch(() => null),
    services.sender.health([APP_TOPIC, CARD_TOPIC]).catch(() => null),
  ]);
  const state = {
    database: pauses !== null,
    sender: sender !== null,
    apple: sender?.apple_ok ?? false,
    sends: sender?.sends_ok ?? false,
    pauses: pauses ?? false,
  };
  const ok = Object.values(state).every(Boolean);
  return answer(ok ? 200 : 503, ok ? 'ok' : 'bad', {
    ...state,
    apple_answers: sender?.apple ?? {},
  });
}

export async function respond(request: Request, services: Services, now = Date.now()) {
  const { pathname } = new URL(request.url);
  const { method } = request;
  try {
    if (pathname === '/health' && method === 'GET') return await health(services, now);
    if (pathname === '/v1/send' && method === 'POST') return await send(request, services, now);
    const pass_id = PASS_PATH.exec(pathname)?.[1];
    if (pass_id && (method === 'PUT' || method === 'DELETE')) {
      const network = network_of(request.headers.get('cf-connecting-ip') ?? 'unknown');
      if (!(await services.permits(network))) return answer(429, 'limit', { retry_after: 60 });
      const act = method === 'PUT' ? put_pass : delete_pass;
      return await act(request, services.database, pass_id, now);
    }
    return answer(404, 'not_found');
  } catch {
    log_fault('front', 503);
    return unavailable();
  }
}
