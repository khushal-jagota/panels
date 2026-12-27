/** The state of the service. One object holds it, so a request for it costs almost nothing. */
import { answer } from './common.ts';
import type { Database, HealthState, SenderHealth } from './contracts.ts';
import { proofs_ok } from './proofs.ts';
import { pauses_ok } from './sending.ts';
import { APP_TOPIC, CARD_TOPIC } from './topics.ts';

const HOLD_MS = 2 * 60_000;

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
  private readonly read: (now: number) => Promise<HealthState>;
  private held: { at: number; state: Promise<HealthState> } | undefined;
  constructor(read: (now: number) => Promise<HealthState>) {
    this.read = read;
  }
  get(now: number): Promise<HealthState> {
    if (!this.held || now - this.held.at >= HOLD_MS) this.held = { at: now, state: this.read(now) };
    return this.held.state;
  }
}
export async function health_answer(
  database: Database,
  health: () => Promise<HealthState>,
): Promise<Response> {
  const state = await health().catch(async () => ({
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
  const { apple_answers, ...parts } = state;
  const ok = Object.values(parts).every(Boolean);
  return answer(ok ? 200 : 503, ok ? 'ok' : 'bad', { ...state });
}
