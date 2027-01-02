/** One save of the home. A page is all its saves, one after the other. */
export interface PageSave {
  /** Random. It names the place in the page where this save ends. */
  readonly id: string;
  /** The window that made the steps, or `home`. */
  readonly client: string;
  readonly steps: readonly unknown[];
}
/** What a window sends. The home takes it only if nobody else wrote after `place`. */
export interface StepsToSend extends Omit<PageSave, 'id'> {
  readonly place: string;
  /**
   * How many steps this window sent before these, from the same place. So several acts can go out in
   * a row, and the home sees if one of them is missing.
   */
  readonly after_mine: number;
}
/** The place before the first save. */
export const START_OF_PAGE = 'start';
/** The `client` of the steps that the home adds, such as the id of a new block. */
export const HOME_CLIENT = 'home';
