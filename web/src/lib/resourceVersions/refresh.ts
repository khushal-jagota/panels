import { queryClient } from '../queryClient';
import { createResourceCoordinator } from './coordinator';

const resources = createResourceCoordinator(queryClient);

export function refreshScreen(): Promise<void> {
  return resources.refresh();
}

export function stopScreenRefresh(): void {
  resources.stop();
}
