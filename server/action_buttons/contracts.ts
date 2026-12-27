import type { AreaServices } from '../core/authority/register.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { PageAction, PressAnswer } from '../shared/pages.ts';

/** The Manager or The Boss whose page holds the button. */
export type Holder = Principal & { kind: 'manager' | 'chief' };
export type Step = PageAction['do'];

export interface Press {
  services: AreaServices;
  /** The User, who pressed. */
  presser: RequestContext;
  holder: Holder;
  action: PageAction;
  press_id: string;
  /** Put the answer of the User into a text of the action. */
  fill: (text: string) => string;
}
/** One thing that a button can do. A new kind is a file here and a line in `kinds/index.ts`. */
export interface ActionKind {
  /** The fields that its step can have beside `kind`. */
  readonly fields: readonly string[];
  /** The texts that can hold the answer of the User. */
  texts(step: Step): unknown[];
  /** What the step names and that is gone, in a sentence for the User. */
  missing?(sql: ReadSql, step: Step): string | null;
  /** Refuse a step that a press cannot do, when the page is saved. */
  check(tx: TransactionSql, holder: Holder, step: Step, now: number): void;
  press(press: Press): Promise<PressAnswer>;
}
