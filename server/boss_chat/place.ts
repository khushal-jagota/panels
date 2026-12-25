/** All that the shared part and a place know about each other. */
export interface Place {
  open(from: {
    take(message: { id: string; text: string; written_at: number }): Promise<'taken' | 'refused'>;
    not_before: number | null; // the time of the last restore
  }): void;
  post(id: string, text: string): Promise<void>; // ends when the text is there. The same ID is there one time.
  close(): Promise<void>; // also ends a post that waits
}
/** The shared part gives it to a place when it makes the place. */
export interface Saved {
  read(): string | null;
  write(value: string | null): void; // the first value starts a new link at "now". Null ends the link.
}
