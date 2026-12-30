/** The state of the service. One object holds it, so a request for it costs almost nothing. */
import { answer } from './common.ts';
import type { Database, HealthState, SenderHealth } from './contracts.ts';
import { proofs_ok } from './proofs.ts';
import { pauses_ok } from './sending.ts';
import { APP_TOPIC, CARD_TOPIC } from './topics.ts';

/** The object holds it, and then each copy of the front, so a fault shows after about two minutes. */
const HOLD_MS = 60_000;

export async function read_health(
  database: Database,
  proof_key: string | undefined,
  ask_sender: (topics: string[]) => Promise<SenderHealth>,
  now: number,
): Promise<HealthState> {
  const [pauses, sender] = await Promise.all([
    pauses_ok(database, now).catch(() => null),
    ask_sender([APP_TOPIC, CARD_TOPIC]).catch(() => null),
  ]);
  return {
    database: pauses !== null,
    sender: sender !== null,
    apple: sender?.apple_ok ?? false,
    sends: sender?.sends_ok ?? false,
    pauses: pauses ?? false,
    proofs: proofs_ok(proof_key),
    apple_answers: sender?.apple ?? {},
  };
}
export class HeldHealth {
  private held: { at: number; state: Promise<HealthState> } | undefined;
  has(now: number): boolean {
    return this.held !== undefined && now - this.held.at < HOLD_MS;
  }
  /** Requests at the same moment share one question. */
  get(now: number, read: () => Promise<HealthState>): Promise<HealthState> {
    if (!this.held || !this.has(now)) this.held = { at: now, state: read() };
    return this.held.state;
  }
}
/** What the front says. It also has an answer when the object is silent. */
export const ask_health = (
  database: Database,
  health: () => Promise<HealthState>,
): Promise<HealthState> =>
  health().catch(async () => ({
    // The object that holds the state is also the way to the sender.
    database: await database
      .prepare('SELECT 1')
      .first()
      .then(
        () => true,
        () => false,
      ),
    sender: false,
    apple: false,
    sends: false,
    pauses: false,
    proofs: false,
    apple_answers: {},
  }));
export function health_answer(state: HealthState): Response {
  const { apple_answers, ...parts } = state;
  const ok = Object.values(parts).every(Boolean);
  return answer(ok ? 200 : 503, ok ? 'ok' : 'bad', { ...state });
}
