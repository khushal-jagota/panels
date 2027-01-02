/** One save of the home. A page is all its saves, one after the other. */
export interface PageSave {
  /** Random. It names the place in the page where this save ends. */
  readonly id: string;
  /** The window that made the steps, or `home`. */
  readonly client: string;
  readonly steps: readonly unknown[];
}
/** What a window sends. The home takes it only if `place` is still the newest one. */
export interface StepsToSend extends Omit<PageSave, 'id'> {
  readonly place: string;
}
/** The place before the first save. */
export const START_OF_PAGE = 'start';
/** The `client` of the steps that the home adds, such as the id of a new block. */
export const HOME_CLIENT = 'home';
