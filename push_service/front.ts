import { answer, log_fault, too_many, unavailable } from './common.ts';
import type { Networks, Services } from './contracts.ts';
import { ask_health, health_answer } from './health.ts';
import { delete_pass, put_pass } from './passes.ts';
import { send_proof } from './proofs.ts';
import { send } from './sending.ts';

/** One place of Cloudflare writes at most about one line a minute for a fault of the front. */
const LOG_EVERY_MS = 60_000;
let logged_at = -Infinity;
const PASS_PATH = /^\/v1\/passes\/([a-f0-9]{32})$/;

/** An IPv6 customer owns at least a /64, and often a /48. */
export function networks_of(address: string): Networks {
  if (!address.includes(':')) return { near: address, wide: null };
  const [head, tail] = address.toLowerCase().split('::');
  const groups = (part = '') => (part ? part.split(':') : []);
  const zeros = Array(Math.max(0, 8 - groups(head).length - groups(tail).length)).fill('0');
  const all = [...groups(head), ...(tail === undefined ? [] : zeros), ...groups(tail)].map(
    (group) => group.replace(/^0+(?=.)/, ''),
  );
  return { near: all.slice(0, 4).join(':'), wide: all.slice(0, 3).join(':') };
}

export async function respond(request: Request, services: Services, now = Date.now()) {
  const { pathname } = new URL(request.url);
  const { method } = request;
  const { kept } = services;
  try {
    kept.waits.forget(now);
    const networks = networks_of(request.headers.get('cf-connecting-ip') ?? 'unknown');
    if (!(await services.permits('all', networks))) return too_many();
    if (pathname === '/health' && method === 'GET') {
      if (!kept.health.has(now) && !(await services.permits('sender', networks))) return too_many();
      const state = kept.health.get(now, () => ask_health(services.database, services.health));
      services.finish(state);
      return health_answer(await state);
    }
    if (pathname === '/v1/send' && method === 'POST') return await send(request, services, now);
    const asks_proof = pathname === '/v1/proofs' && method === 'POST';
    const pass_id = PASS_PATH.exec(pathname)?.[1];
    if (asks_proof || (pass_id && (method === 'PUT' || method === 'DELETE'))) {
      if (!(await services.permits('passes', networks))) return too_many();
      if (asks_proof) return await send_proof(request, services, now, networks);
      const act = method === 'PUT' ? put_pass : delete_pass;
      return await act(request, services, pass_id!, now);
    }
    return answer(404, 'not_found');
  } catch {
    if (now - logged_at >= LOG_EVERY_MS) {
      logged_at = now;
      log_fault('front', 503);
    }
    return unavailable();
  }
}
