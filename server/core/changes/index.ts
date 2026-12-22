export class Signal {
  #subscribers = new Set<() => void>();

  subscribe(subscriber: () => void): () => void {
    this.#subscribers.add(subscriber);
    return () => {
      this.#subscribers.delete(subscriber);
    };
  }

  emit(): void {
    for (const subscriber of [...this.#subscribers]) {
      try {
        subscriber();
      } catch (error) {
        console.error('change signal subscriber failed', error);
      }
    }
  }
}

export const ATTENTION_CHANGED = 'attention_changed';

export class ChangeSignal extends Signal {
  readonly attention = new Signal();
}
