/** The agent whose page holds the buttons. ManagerFrame gives it. */
export const BUTTON_HOLDER = Symbol("button-holder");
export type ButtonHolder = {
  /** The address of the agent in the API. */
  readonly path: string;
  readonly pressable: boolean;
  openChat: () => void;
};
