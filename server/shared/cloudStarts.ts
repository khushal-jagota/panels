/** What the home says to the program of a cloud Worker about the start of its task. */
export type CloudStart =
  | { readonly state: 'started'; readonly task: string }
  | { readonly state: 'refused'; readonly words: string }
  /** The maker can have made a task, and we do not know its ID. */
  | { readonly state: 'unknown' }
  /** The maker answered in a form that we do not know. */
  | { readonly state: 'changed' }
  /** Nothing went out. A person must first answer this card. */
  | { readonly state: 'waits'; readonly card: string };
