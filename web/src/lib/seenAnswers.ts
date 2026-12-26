export const READ_AGAIN = { message: "The answers are different now. Read them, then press again." };

/** How long new answers from the page of an agent that asks first stand before a press can send them. */
export const READ_MS = 1000;

/** The person sees the words that go. */
export class SeenAnswers {
  private seen: string | null = null;
  private endsUnseen = false;
  constructor(private readonly shown: () => string) {}
  /** For the button that sends. */
  readonly press = {
    onpointerdown: (event: PointerEvent): void => { this.seen = this.shownOn(event); },
    onpointerup: (): void => { this.endsUnseen = this.seen === null; },
    /** A screen reader can press without a pointer. A touch gives this event at its end. */
    onmousedown: (event: MouseEvent): void => {
      if (!this.endsUnseen) this.seen ??= this.shownOn(event);
      this.endsUnseen = false;
    },
    onkeydown: (event: KeyboardEvent): void => {
      if (!event.repeat) this.seen = this.shown();
      else if (event.key === "Enter") event.preventDefault();
    },
  };
  /** A press that starts while the button is off does not count. */
  private shownOn(press: MouseEvent): string {
    return (press.currentTarget as HTMLButtonElement).disabled ? "" : this.shown();
  }
  /** The words at the start of this press. A click from a key of the app has no other start. */
  take(click: UIEvent): string {
    const seen = this.seen ?? (click.detail ? "" : this.shown());
    this.seen = null;
    return seen;
  }
}
