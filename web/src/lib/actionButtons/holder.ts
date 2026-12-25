/** The agent whose page holds the buttons. */
export const BUTTON_HOLDER = Symbol("button-holder");
export type ButtonHolder = {
  /** The address of the agent in the API. */
  readonly path: string;
  readonly pressable: boolean;
  /** Absent where no chat stands beside the buttons. */
  openChat?: () => void;
};
