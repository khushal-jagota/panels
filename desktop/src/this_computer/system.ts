// The facts of the system that the app runs on. Setup itself still knows only the Mac.
import { linux } from './linux';
import { mac } from './mac';

export interface System {
  /** The folder of a home that is in its usual place. */
  root: string;
  /** The service of that home. */
  service: string;
  /** Where a download stays until it is installed. */
  temporaryFolder(): string;
}

export const system: System = process.platform === 'linux' ? linux : mac;
