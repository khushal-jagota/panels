import { answer, log_fault, unavailable } from './common.ts';
import type { Networks, Services } from './contracts.ts';
import { health_answer } from './health.ts';
import { delete_pass, put_pass } from './passes.ts';
import { send_proof } from './proofs.ts';
import { send } from './sending.ts';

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
  try {
    if (pathname === '/health' && method === 'GET')
      return await health_answer(services.database, services.health);
    if (pathname === '/v1/send' && method === 'POST') return await send(request, services, now);
    const asks_proof = pathname === '/v1/proofs' && method === 'POST';
    const pass_id = PASS_PATH.exec(pathname)?.[1];
    if (asks_proof || (pass_id && (method === 'PUT' || method === 'DELETE'))) {
      const networks = networks_of(request.headers.get('cf-connecting-ip') ?? 'unknown');
      if (!(await services.permits(networks))) return answer(429, 'limit', { retry_after: 60 });
      if (asks_proof) return await send_proof(request, services, now);
      const act = method === 'PUT' ? put_pass : delete_pass;
      return await act(request, services, pass_id!, now);
    }
    return answer(404, 'not_found');
  } catch {
    log_fault('front', 503);
    return unavailable();
  }
}
