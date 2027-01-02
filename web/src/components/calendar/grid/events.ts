/** What the grid gets, and what it tells. Nothing of the home, of a service or of a time zone. */
export type View = "day" | "week" | "month" | "agenda";

export interface GridEvent {
  /** One event on one day. */
  readonly key: string;
  readonly title: string;
  /** A row on top, and not a place in the hours. */
  readonly whole: boolean;
  /** Where it stands, in minutes of the clock (`days.ts`). A whole day ends at the next midnight. */
  readonly start: number;
  readonly end: number;
  /** What the clock shows when it ends. It is before `start` if the clock went back in between. */
  readonly endClock: number;
  readonly colour: string;
  readonly look: "plain" | "waiting" | "maybe" | "no" | "out" | "quiet";
  /** A working place is one long bar, and no line of its own in a list. */
  readonly workplace: boolean;
  readonly place: string;
  /** An agent of Regular Staff whose work this is. Then only the start counts. */
  readonly agent: string | null;
  readonly call: { readonly name: string; readonly link: string } | null;
  readonly othersDeclined: boolean;
  /** Why the last change did not hold. */
  readonly problem: string | null;
  readonly over: boolean;
  /** Minutes until it starts, and below 0 after that. */
  readonly startsIn: number;
}

export interface GridSettings {
  /** The weekday on which a week starts: 0 is Sunday. */
  readonly firstDay: number;
  readonly h24: boolean;
  readonly weekends: boolean;
}

/** What a person did. A time is always a minute of the clock. */
export type Told =
  | { readonly is: "open"; readonly key: string }
  /** A day was pressed: it opens as a day, or the open day closes to its week. */
  | { readonly is: "into_day"; readonly day: number }
  | { readonly is: "out_of_day" }
  /** Another day, in the same view. */
  | { readonly is: "to_day"; readonly day: number }
  /** Two fingers turned the page. */
  | { readonly is: "turned"; readonly day: number }
  /** The list scrolled, and this day is on top. */
  | { readonly is: "scrolled"; readonly day: number }
  /** The event goes to this day and time. */
  | { readonly is: "goes"; readonly key: string; readonly to: GridTime }
  | { readonly is: "new"; readonly at: GridTime };
export interface GridTime { readonly whole: boolean; readonly start: number; readonly end: number }
