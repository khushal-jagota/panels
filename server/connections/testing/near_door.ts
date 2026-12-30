import type { MachineDoor } from '../replica/door.ts';

/** The door of a machine whose home always answers. */
export const NEAR_DOOR = {
  run: (_agent: unknown, _request: unknown, at_home: (signal?: AbortSignal) => unknown) =>
    at_home(),
  only_at_home: (_agent: unknown, at_home: (signal?: AbortSignal) => unknown) => at_home(),
  look: (_from_copy: unknown, at_home: (patient: boolean) => unknown) => at_home(true),
} as unknown as MachineDoor;
