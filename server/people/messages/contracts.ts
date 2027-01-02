export interface Contact {
  address: string;
  name?: string;
}

export interface Recipient extends Contact {
  role?: 'to' | 'cc';
}

export interface MessageFile {
  id: string;
  name: string;
  type: string;
  size: number;
}

export interface Message {
  service: string;
  account: string;
  id: string;
  conversation: string;
  /** Unix time in milliseconds. */
  at: number;
  direction: 'in' | 'out';
  from: Contact;
  to: readonly Recipient[];
  subject?: string;
  text: string;
  files: readonly MessageFile[];
  answers?: string;
  group?: string;
}

export interface OutgoingMessage {
  /** Stable across checks for this one attempt. */
  attempt: string;
  to: readonly Recipient[];
  subject?: string;
  text: string;
  conversation?: string;
  answers?: string;
}

export type WriteResult =
  { state: 'sent'; id: string } | { state: 'refused'; reason: string } | { state: 'cannot tell' };

/** One connection. The caller supplies its authority when it creates the adapter. */
export interface MessageService {
  /** A null mark starts at the current position. */
  readSince(mark: string | null): Promise<{ messages: readonly Message[]; mark: string }>;
  older(
    addresses: readonly string[],
    page: string | null,
  ): Promise<{ messages: readonly Message[]; next: string | null }>;
  openFile(message: string, file: string): Promise<Uint8Array>;
  write(message: OutgoingMessage): Promise<WriteResult>;
  isItThere(message: OutgoingMessage): Promise<'yes' | 'no' | 'cannot tell'>;
}
