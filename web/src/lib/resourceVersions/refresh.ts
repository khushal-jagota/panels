import { writable, type Readable } from 'svelte/store';
import { queryClient } from '../queryClient';
import { createResourceCoordinator } from './coordinator';

const going = writable(false);
/** A revision check waits for the server's answer. */
export const revisionCheckGoing: Readable<boolean> = going;

const resources = createResourceCoordinator(queryClient, going.set);

export function refreshScreen(): Promise<void> {
  return resources.refresh();
}

export function readNow(queryKey: readonly unknown[]): void {
  resources.readNow(queryKey);
}

export function stopScreenRefresh(): void {
  resources.stop();
}
