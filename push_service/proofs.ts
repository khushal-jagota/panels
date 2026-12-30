/**
 * The proof that a phone receives our pushes: one fixed secret for each alert token. Only Apple
 * brings it to the phone, so a pass with it comes from that phone. Nothing about it is stored.
 */
import {
  answer,
  APPLE_TOKEN,
  bad_request,
  bytes_of,
  count_today,
  refused_today,
  exact_fields,
  hash_of,
  hex_of,
  json_body,
  log_fault,
  SECRET,
  too_many,
  uncount_today,
  unavailable,
} from './common.ts';
import { APP_TOPIC } from './topics.ts';
import type { AppleAnswer, Networks, Services } from './contracts.ts';

/** For all phones together. A question that Apple does not take counts here too. */
const ALL_PROOFS_PER_DAY = 10_000;
const PROOFS_PER_DAY = 5;
/** A phone that is offline gets it later. It never becomes too old. */
const LIFETIME_SECONDS = 24 * 3600;
const words = (token: string) => new TextEncoder().encode(`rs-phone-proof-1 ${token}`);

export const proofs_ok = (key: string | undefined): key is string => SECRET.test(key ?? '');
async function signing_key(key: string | undefined): Promise<CryptoKey> {
  if (!proofs_ok(key)) throw new Error('The proof key is missing.');
  const how = { name: 'HMAC', hash: 'SHA-256' };
  return crypto.subtle.importKey('raw', bytes_of(key), how, false, ['sign', 'verify']);
}
export async function proves(
  key: string | undefined,
  token: string,
  proof: string | undefined,
): Promise<boolean> {
  const signing = await signing_key(key);
  return (
    proof !== undefined && crypto.subtle.verify('HMAC', signing, bytes_of(proof), words(token))
  );
}

export async function send_proof(
  request: Request,
  services: Services,
  now: number,
  networks: Networks,
): Promise<Response> {
  const token = exact_fields(await json_body(request), ['token'])?.token;
  if (typeof token !== 'string' || !APPLE_TOKEN.test(token)) return bad_request();
  const signed = await crypto.subtle.sign(
    'HMAC',
    await signing_key(services.proof_key),
    words(token),
  );
  const subject = `proof:${await hash_of(token)}`;
  const all = { subject: 'all proofs', most: ALL_PROOFS_PER_DAY };
  const own = { subject, most: PROOFS_PER_DAY };
  // A proof that must wait counts nowhere, so the front asks the sender first.
  const full = await refused_today(services.database, now, all, own);
  if (full) return full;
  const { waits } = services.kept;
  const left = await waits.left(networks.near, now);
  if (left) return unavailable(left);
  if (!(await services.permits('sender', networks))) return too_many();
  const wait = await services.proof_wait(networks);
  if (wait) {
    await waits.keep(networks.near, wait, now);
    return unavailable(wait);
  }
  const refused = await count_today(services.database, now, all, own);
  if (refused) return refused;
  let result: AppleAnswer;
  try {
    result = await services.send({
      token,
      topic: APP_TOPIC,
      push_type: 'alert',
      expiration: Math.floor(now / 1000) + LIFETIME_SECONDS,
      collapse_id: 'rs-phone-proof',
      payload: JSON.stringify({
        aps: {
          alert: { title: 'Regular Staff', body: 'This iPhone can get notifications.' },
          'interruption-level': 'passive',
        },
        proof: hex_of(signed),
      }),
      proof: true,
      networks,
    });
  } catch {
    // The sender stopped in the middle, so the phone can still get it.
    log_fault('sender', 0);
    return unavailable();
  }
  if (result.status === 200) return answer(200, 'asked');
  // After a timeout, the phone can still get it.
  if (result.reason !== 'Timeout') await uncount_today(services.database, subject, now);
  log_fault('proof', `${result.status} ${result.reason ?? ''}`.trim());
  return unavailable();
}
