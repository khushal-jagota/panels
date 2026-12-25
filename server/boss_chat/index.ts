/** Lets the User talk with The Boss from another place. The home uses only `start` and `close`. */
import type { ChangeSignal } from '../core/changes/index.ts';
import { LinkedPlace, type BossChatServices, type PlaceMaker } from './linked_place.ts';

export type { PlaceMaker } from './linked_place.ts';

export class BossChat {
  private readonly places: readonly LinkedPlace[];
  private readonly services: BossChatServices & { readonly changes: ChangeSignal };
  private stop_listening: (() => void) | null = null;

  constructor(
    services: BossChatServices & { readonly changes: ChangeSignal },
    makers: readonly PlaceMaker[],
  ) {
    this.services = services;
    this.places = makers.map((maker) => new LinkedPlace(services, maker));
  }
  /** `restored_at` is the time of a restore that this home did not settle yet, in seconds. */
  start(restored_at: number | null): void {
    const { changes, conversations } = this.services;
    if (restored_at !== null) for (const place of this.places) place.restored(restored_at);
    this.stop_listening = changes.subscribe(() => {
      for (const place of this.places) place.carry();
    });
    conversations.write_admission.on_close(() => {
      for (const place of this.places) place.close();
    });
    conversations.write_admission.on_open(() => {
      if (this.stop_listening !== null) for (const place of this.places) place.open();
    });
  }
  async close(): Promise<void> {
    this.stop_listening?.();
    this.stop_listening = null;
    for (const place of this.places) place.close();
    await this.settled();
  }
  async settled(): Promise<void> {
    await Promise.all(this.places.map((place) => place.settled()));
  }
}
