// The facts of the system that the app runs on.
import { linuxDesktop } from './platform';
export { words } from './platform';
import { linux } from './linux';
import { mac } from './mac';

export interface System {
  /** The folder of a home that is in its usual place. */
  root: string;
  /** The service of that home. */
  service: string;
  /** Where a download stays until it is installed. */
  temporaryFolder(): string;
  homePackage: 'linux_home' | 'mac_home';
  machinePackage: 'linux_executor' | 'mac';
  joinEntry: string;
  joinPaths(): string[];
  hasMachine(): boolean;
  joinOptions(runtime: { node: string; payload: string }): Record<string, unknown>;
  port(service: string, folder: string): string | null;
  off(service: string): boolean;
  canHold(root: string): boolean;
  supported(): boolean;
  pathProblem(root: string): string | null;
  check(): void;
  runtime(payload: string, revision: string, machine: boolean): string;
  notification: { icon?: string };
  tailscale: string[];
}

export const system: System = linuxDesktop ? linux : mac;
